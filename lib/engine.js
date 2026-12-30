// TinyASR runtime manager for OpenCode Desktop.
//
// Responsibilities:
//  - find or bootstrap a Python 3.12+ interpreter with the `tinyasr` package
//    (prefers a uv-managed venv inside the plugin's private data directory),
//  - keep one persistent Python worker alive with the en-ru-uk model loaded,
//  - send WAV files to it and return transcripts with word timestamps.
//
// No Node built-ins are used: everything goes through OpenCode host services (Process, App, Console).

const { HELPER_SOURCE } = require("./helper.js");

const TINYASR_SPEC = "tinyasr>=0.2.0,<0.3.0";
const MODEL_ID = "en-ru-uk";

class VoiceError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code) {
    super(message);
    this.name = "VoiceError";
    this.code = code || "voice";
  }
}

function errorText(error) {
  if (!error) return "Unknown error";
  if (typeof error === "string") return error;
  if (error.message) return String(error.message);
  return String(error);
}

function clip(text, max) {
  const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function joinPath(base, ...parts) {
  const s = String(base || "");
  const sep = s.includes("\\") && !s.includes("/") ? "\\" : "/";
  const clean = s.replace(/[\\/]+$/, "");
  const tail = parts
    .map((p) => String(p == null ? "" : p).replace(/^[\\/]+|[\\/]+$/g, ""))
    .filter(Boolean)
    .join(sep);
  return tail ? clean + sep + tail : clean;
}

function shQuote(value) {
  return "'" + String(value).replace(/'/g, "'\"'\"'") + "'";
}

function cmdQuote(value) {
  return '"' + String(value).replace(/"/g, '""') + '"';
}

class TinyAsrEngine {
  /**
   * @param {{
   *   ctx: any,
   *   Process: any,
   *   Console?: any,
   *   App: any,
   *   Platform?: string,
   *   dataDir: string,
   *   options?: Record<string, any>,
   *   onStatus?: (status: any) => void,
   * }} env
   */
  constructor(env) {
    this.ctx = env.ctx;
    this.Process = env.Process;
    this.Console = env.Console || null;
    this.App = env.App;
    this.platform = env.Platform || (env.App && env.App.Platform) || "linux";
    this.dataDir = env.dataDir;
    this.options = env.options || {};
    this.onStatus = typeof env.onStatus === "function" ? env.onStatus : () => {};
    this.model = typeof this.options.model === "string" && this.options.model.trim() ? this.options.model.trim() : MODEL_ID;
    const t = Number(this.options.threads);
    this.threads = Number.isFinite(t) && t > 0 ? Math.max(1, Math.min(16, Math.floor(t))) : 0;

    /** @type {{ stage: string, error: string, detail: string, model: string, languages: string[], python: string, pythonVersion: string, package: string, log: string }} */
    this.status = {
      stage: "idle",
      error: "",
      detail: "",
      model: this.model,
      languages: [],
      installedPacks: [],
      python: "",
      pythonVersion: "",
      package: "",
      log: "",
    };

    /** @type {ProcessHandle | null} */
    this.handle = null;
    this.ready = false;
    this.disposed = false;
    this.buffer = "";
    this.stderrTail = "";
    this.nextId = 1;
    /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void, timer: any }>} */
    this.pending = new Map();
    this.progressHandlers = new Map();
    /** @type {{ resolve: (value: any) => void, reject: (error: Error) => void, timer: any, settled: boolean } | null} */
    this.readyWaiter = null;
    /** @type {Promise<void> | null} */
    this.starting = null;
    this.generation = 0;
    this.runtime = null;
  }

  isReady() {
    return Boolean(this.ready && this.handle && this.handle.Running());
  }

  _update(patch) {
    Object.assign(this.status, patch || {});
    try {
      this.onStatus(this.status);
    } catch {
      // host callbacks must not break the engine
    }
  }

  _shortOut(res) {
    if (!res) return "";
    const bits = [];
    if (res.error) bits.push(String(res.error));
    if (res.stderr) bits.push(String(res.stderr));
    if (!bits.length && res.stdout) bits.push(String(res.stdout));
    return clip(bits.join(" "), 400);
  }

  _venvPaths() {
    const dir = joinPath(this.dataDir, "venv");
    const py =
      this.platform === "windows"
        ? joinPath(dir, "Scripts", "python.exe")
        : joinPath(dir, "bin", "python");
    return { dir, py };
  }

  async _tryInterpreter(program, args) {
    try {
      const res = await this.Process.RunAsync({
        program,
        args: [...(args || []), "-c", "import tinyasr; print('voice-tinyasr-ok')"],
        timeout: 25,
      });
      if (res && res.ok && String(res.stdout || "").includes("voice-tinyasr-ok")) {
        return { ok: true, program, args: args || [] };
      }
      return { ok: false, detail: this._shortOut(res) || "import tinyasr failed" };
    } catch (error) {
      return { ok: false, detail: errorText(error) };
    }
  }

  async _findInterpreter() {
    const venv = this._venvPaths();
    const configured =
      typeof this.options.pythonBinary === "string" && this.options.pythonBinary.trim()
        ? this.options.pythonBinary.trim()
        : "";
    /** @type {{ program: string, args: string[] }[]} */
    const candidates = [];
    if (configured) candidates.push({ program: configured, args: [] });
    candidates.push({ program: venv.py, args: [] });
    if (this.platform === "windows") {
      candidates.push({ program: "python", args: [] });
      candidates.push({ program: "py", args: ["-3"] });
    } else {
      candidates.push({ program: "python3", args: [] });
      candidates.push({ program: "python", args: [] });
    }
    const notes = [];
    for (const candidate of candidates) {
      const checked = await this._tryInterpreter(candidate.program, candidate.args);
      if (checked.ok) return { ok: true, program: candidate.program, args: candidate.args };
      notes.push(`${candidate.program}: ${checked.detail}`);
    }
    return { ok: false, notes };
  }

  async _runShell(command, timeoutSec) {
    if (this.platform === "windows") {
      return await this.Process.RunAsync({
        program: "cmd",
        args: ["/d", "/s", "/c", command],
        timeout: timeoutSec,
      });
    }
    return await this.Process.RunAsync({
      program: "bash",
      args: ["-lc", command],
      timeout: timeoutSec,
    });
  }

  async _findOnPath(command) {
    const probe =
      this.platform === "windows"
        ? `where ${command}`
        : `command -v ${command} || true; for p in "$HOME/.local/bin/${command}" "$HOME/.cargo/bin/${command}" "/opt/homebrew/bin/${command}" "/usr/local/bin/${command}"; do [ -x "$p" ] && echo "$p"; done`;
    let res = null;
    try {
      res = await this._runShell(probe, 12);
    } catch {
      return "";
    }
    if (!res || !res.ok) return "";
    const lines = String(res.stdout || "")
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.length ? lines[lines.length - 1] : "";
  }

  async _bootstrapViaUv() {
    const uv = await this._findOnPath("uv");
    if (!uv) return { ok: false, detail: "uv not found on PATH" };
    const venv = this._venvPaths();
    const q = this.platform === "windows" ? cmdQuote : shQuote;
    try {
      const mkdirCmd =
        this.platform === "windows"
          ? `if not exist ${q(this.dataDir)} mkdir ${q(this.dataDir)}`
          : `mkdir -p ${q(this.dataDir)}`;
      await this._runShell(mkdirCmd, 15);
      this._update({ stage: "installing", detail: `Creating Python 3.12 environment with uv…` });
      const make = await this._runShell(
        `${q(uv)} venv --python 3.12 ${q(venv.dir)}`,
        240,
      );
      if (!make || !make.ok) {
        return { ok: false, detail: `uv venv failed: ${this._shortOut(make) || "unknown error"}` };
      }
      this._update({ stage: "installing", detail: `Installing tinyasr package…` });
      const install = await this._runShell(
        `${q(uv)} pip install --python ${q(venv.py)} --only-binary=:all: ${q(TINYASR_SPEC)}`,
        360,
      );
      if (!install || !install.ok) {
        return { ok: false, detail: `uv pip install failed: ${this._shortOut(install) || "unknown error"}` };
      }
      const verified = await this._tryInterpreter(venv.py, []);
      if (!verified.ok) return { ok: false, detail: `venv created but import failed: ${verified.detail}` };
      return { ok: true, program: venv.py, args: [] };
    } catch (error) {
      return { ok: false, detail: errorText(error) };
    }
  }

  async _findSystemPython() {
    const names = this.platform === "windows" ? ["python"] : ["python3.12", "python3", "python"];
    const tried = [];
    for (const name of names) {
      try {
        const res = await this.Process.RunAsync({
          program: name,
          args: ["-c", "import sys; print(sys.version_info[0]); print(sys.version_info[1])"],
          timeout: 12,
        });
        if (!res || !res.ok) {
          tried.push(`${name}: ${this._shortOut(res) || "not runnable"}`);
          continue;
        }
        const lines = String(res.stdout || "")
          .trim()
          .split(/\r?\n/)
          .map((v) => v.trim());
        const major = Number(lines[0]);
        const minor = Number(lines[1]);
        if (major === 3 && minor >= 12) return { ok: true, program: name };
        tried.push(`${name}: Python ${lines[0]}.${lines[1]} (need 3.12+)`);
      } catch (error) {
        tried.push(`${name}: ${errorText(error)}`);
      }
    }
    return { ok: false, detail: tried.join("; ") || "no python found" };
  }

  async _bootstrapViaVenv() {
    const sys = await this._findSystemPython();
    if (!sys.ok) return { ok: false, detail: `No Python 3.12+ found (${sys.detail})` };
    const venv = this._venvPaths();
    try {
      this._update({ stage: "installing", detail: `Creating Python environment with ${sys.program}…` });
      const make = await this.Process.RunAsync({
        program: sys.program,
        args: ["-m", "venv", "--clear", venv.dir],
        timeout: 180,
      });
      if (!make || !make.ok) {
        return { ok: false, detail: `venv creation failed: ${this._shortOut(make) || "unknown error"}` };
      }
      this._update({ stage: "installing", detail: `Installing tinyasr package…` });
      const install = await this.Process.RunAsync({
        program: venv.py,
        args: ["-m", "pip", "install", "--only-binary=:all:", TINYASR_SPEC],
        timeout: 360,
      });
      if (!install || !install.ok) {
        return { ok: false, detail: `pip install failed: ${this._shortOut(install) || "unknown error"}` };
      }
      const verified = await this._tryInterpreter(venv.py, []);
      if (!verified.ok) return { ok: false, detail: `venv created but import failed: ${verified.detail}` };
      return { ok: true, program: venv.py, args: [] };
    } catch (error) {
      return { ok: false, detail: errorText(error) };
    }
  }

  async _prepareInterpreter() {
    this._update({ stage: "checking", error: "", detail: "Looking for TinyASR runtime…" });
    const found = await this._findInterpreter();
    if (found.ok) return found;
    const failures = [];
    if (Array.isArray(found.notes) && found.notes.length) {
      failures.push(found.notes.slice(0, 2).join(" | "));
    }
    const uv = await this._bootstrapViaUv();
    if (uv.ok) return uv;
    failures.push(uv.detail);
    const py = await this._bootstrapViaVenv();
    if (py.ok) return py;
    failures.push(py.detail);
    throw new VoiceError(
      "Could not prepare TinyASR. Install uv (https://docs.astral.sh/uv/) or Python 3.12+, or set `pythonBinary` in the plugin options. " +
        failures.filter(Boolean).join(" · "),
      "bootstrap_failed",
    );
  }

  _settleReady(ok, value) {
    const waiter = this.readyWaiter;
    if (!waiter || waiter.settled) return;
    waiter.settled = true;
    this.readyWaiter = null;
    if (waiter.timer) {
      try {
        waiter.timer.cancel();
      } catch {
        // ignore
      }
    }
    if (ok) waiter.resolve(value);
    else waiter.reject(value instanceof Error ? value : new VoiceError(String(value || "TinyASR failed to start")));
  }

  _failAll(error) {
    for (const [, entry] of this.pending) {
      if (entry.timer) {
        try {
          entry.timer.cancel();
        } catch {
          // ignore
        }
      }
      entry.reject(error);
    }
    this.pending.clear();
    this.progressHandlers.clear();
  }

  _exitDetail(exit) {
    const bits = [];
    if (exit) {
      if (exit.error) bits.push(String(exit.error));
      if (typeof exit.code === "number") bits.push(`exit code ${exit.code}`);
      if (exit.timedOut) bits.push("timed out");
      if (exit.killed) bits.push("stopped");
    }
    if (this.stderrTail.trim()) bits.push(clip(this.stderrTail.trim().split(/\r?\n/).slice(-2).join(" "), 260));
    return bits.join("; ");
  }

  _onOutput(stream, text) {
    if (stream !== "stdout") {
      this.stderrTail = (this.stderrTail + text).slice(-4000);
      return;
    }
    this.buffer += text;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() || "";
    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, "").trim();
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        // Non-JSON diagnostics (download progress, warnings): keep for error tails.
        this.stderrTail = (this.stderrTail + line + "\n").slice(-4000);
        continue;
      }
      this._onMessage(message);
    }
  }

  _onMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "progress") {
      const handler = this.progressHandlers.get(message.id);
      if (typeof handler === "function") {
        try {
          handler(message);
        } catch {
          // ignore progress callback errors
        }
      }
      return;
    }
    if (message.type === "status") {
      if (message.stage === "loading_model") {
        this._update({
          stage: "loading_model",
          detail: `Loading TinyASR model ${message.model || this.model}…`,
          model: message.model || this.model,
        });
      }
      return;
    }
    if (message.type === "ready") {
      this.ready = true;
      this._update({
        stage: "ready",
        error: "",
        detail: "",
        model: message.model || this.model,
        languages: Array.isArray(message.languages) ? message.languages.map(String) : [],
        installedPacks: Array.isArray(message.installed) ? message.installed.map(String) : this.status.installedPacks,
        pythonVersion: message.python ? String(message.python) : this.status.pythonVersion,
        package: message.tinyasr_version ? String(message.tinyasr_version) : this.status.package,
      });
      this._settleReady(true, message);
      return;
    }
    if (message.type === "fatal") {
      const error = new VoiceError(String(message.error || "TinyASR failed to start"), "worker_fatal");
      this._update({ stage: "error", error: error.message });
      this._settleReady(false, error);
      return;
    }
    if (message.type === "error") {
      this._update({ log: clip(String(message.error || ""), 300) });
      return;
    }
    if (message.id != null) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      this.progressHandlers.delete(message.id);
      if (entry.timer) {
        try {
          entry.timer.cancel();
        } catch {
          // ignore
        }
      }
      if (message.ok) entry.resolve(message.result || {});
      else entry.reject(new VoiceError(String(message.error || "TinyASR request failed")));
    }
  }

  _onExit(exit, handle) {
    if (this.handle !== handle) return;
    this.handle = null;
    this.ready = false;
    this.buffer = "";
    const detail = this._exitDetail(exit);
    const error = new VoiceError("TinyASR helper stopped" + (detail ? `: ${detail}` : ""), "worker_exit");
    this._settleReady(false, error);
    this._failAll(error);
    if (!this.disposed) {
      this._update({ stage: "error", error: error.message });
    }
  }

  async _startWorker(python, gen) {
    this._update({ stage: "starting", error: "", detail: "Starting TinyASR worker…" });
    const workerEnv = {
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      HF_HUB_DISABLE_TELEMETRY: "1",
      VOICE_TINYASR_MODEL: this.model,
      VOICE_MODEL_DIR: joinPath(this.dataDir || "", "models"),
    };
    if (this.threads > 0) workerEnv.VOICE_TINYASR_THREADS = String(this.threads);
    const handle = this.Process.Spawn({
      program: python.program,
      args: [...(python.args || []), "-u", "-c", HELPER_SOURCE],
      keepStdin: true,
      encoding: "utf8",
      env: workerEnv,
    });
    if (gen !== this.generation || this.disposed) {
      try {
        handle.Kill();
      } catch {
        // ignore
      }
      throw new VoiceError("Preparation was cancelled.", "cancelled");
    }
    this.handle = handle;
    this.ready = false;
    this.buffer = "";
    this.stderrTail = "";
    this._update({ python: python.program });
    handle.Output.Connect((stream, text) => this._onOutput(stream, text));
    handle.Exited.Connect((exit) => this._onExit(exit, handle));

    const readyPromise = new Promise((resolve, reject) => {
      const timer = task.delay(600, () => {
        const error = new VoiceError("Timed out while loading TinyASR (model download can take a while).", "startup_timeout");
        this._settleReady(false, error);
        this.stopWorker("TinyASR startup timed out.");
      });
      this.readyWaiter = { resolve, reject, timer, settled: false };
    });

    try {
      await readyPromise;
    } catch (error) {
      if (this.handle === handle) this.stopWorker("TinyASR failed to start.");
      throw error;
    }
    if (gen !== this.generation || this.disposed) {
      this.stopWorker("Preparation was cancelled.");
      throw new VoiceError("Preparation was cancelled.", "cancelled");
    }
    if (this.handle !== handle) {
      throw new VoiceError("TinyASR worker exited during startup.", "worker_exit");
    }
  }

  async _prepare(gen) {
    const python = await this._prepareInterpreter();
    if (gen !== this.generation || this.disposed) throw new VoiceError("Preparation was cancelled.", "cancelled");
    await this._startWorker(python, gen);
  }

  async prepare() {
    if (this.disposed) throw new VoiceError("Voice engine is disposed.");
    if (this.isReady()) return;
    if (this.starting) return this.starting;
    const gen = this.generation;
    const run = this._prepare(gen)
      .catch((error) => {
        if (gen === this.generation && !this.disposed) {
          this._update({ stage: "error", error: errorText(error) });
        }
        throw error;
      })
      .finally(() => {
        if (this.starting === run) this.starting = null;
      });
    this.starting = run;
    return run;
  }

  stopWorker(reason) {
    const handle = this.handle;
    this.handle = null;
    this.ready = false;
    this.buffer = "";
    this.stderrTail = "";
    const error = new VoiceError(reason || "TinyASR stopped.", "stopped");
    this._settleReady(false, error);
    this._failAll(error);
    if (handle) {
      try {
        handle.Kill();
      } catch {
        // process may already be gone
      }
    }
  }

  reset() {
    this.generation += 1;
    this.starting = null;
    this.stopWorker("TinyASR reset.");
    if (!this.disposed) {
      this._update({ stage: "idle", error: "", detail: "", languages: [], python: "", pythonVersion: "" });
    }
  }

  async transcribe(path, language, languages, onProgress) {
    return await this._requestTranscribe({ path }, language, languages, onProgress);
  }

  async transcribeBase64(audioBase64, language, languages, onProgress) {
    return await this._requestTranscribe({ audio_b64: audioBase64 }, language, languages, onProgress);
  }

  async _requestTranscribe(fields, language, languages, onProgress) {
    return await this._request(Object.assign({ op: "transcribe", language, languages: Array.isArray(languages) ? languages : undefined }, fields), 600, onProgress, "Transcription");
  }

  async downloadPacks(packs, onProgress) {
    const result = await this._request({ op: "download", packs: Array.isArray(packs) ? packs : [] }, 900, onProgress, "Model download");
    if (result && Array.isArray(result.installed)) {
      this._update({ installedPacks: result.installed.map(String) });
    }
    return result;
  }

  async _request(body, timeoutSec, onProgress, label) {
    await this.prepare();
    if (!this.isReady()) throw new VoiceError("TinyASR is not ready.", "not_ready");
    const handle = this.handle;
    if (!handle || !handle.Running()) throw new VoiceError("TinyASR helper is not running.", "worker_not_running");
    const id = this.nextId++;
    const payload = JSON.stringify(Object.assign({ id }, body)) + "\n";
    return await new Promise((resolve, reject) => {
      if (typeof onProgress === "function") this.progressHandlers.set(id, onProgress);
      const finish = (fn, value) => {
        this.progressHandlers.delete(id);
        fn(value);
      };
      const timer = task.delay(timeoutSec || 600, () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.progressHandlers.delete(id);
        const error = new VoiceError(`${label || "Request"} timed out.`, "timeout");
        this.stopWorker(`${label || "Request"} timed out.`);
        reject(error);
      });
      this.pending.set(id, {
        resolve: (value) => finish(resolve, value),
        reject: (error) => finish(reject, error),
        timer,
      });
      let written = false;
      try {
        written = handle.Write(payload);
      } catch {
        written = false;
      }
      if (!written) {
        this.pending.delete(id);
        this.progressHandlers.delete(id);
        try {
          timer.cancel();
        } catch {
          // ignore
        }
        reject(new VoiceError("Could not send the request to the TinyASR helper.", "worker_write"));
      }
    });
  }

  dispose() {
    this.disposed = true;
    this.generation += 1;
    this.starting = null;
    this.stopWorker("Plugin stopped.");
  }
}

module.exports = { TinyAsrEngine, VoiceError, MODEL_ID, errorText };
