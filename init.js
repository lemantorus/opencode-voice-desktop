// Voice Input (TinyASR) — GUI plugin for OpenCode Desktop.
//
// Adds mic controls (hold-to-talk and click-to-toggle), a mobile-style recording bar
// with a live animated waveform, composer pills, a session-header mic button, a
// settings page, and palette commands. Recorded audio is transcribed locally by
// TinyASR and inserted into the active prompt using documented OpenCode Desktop APIs.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { TinyAsrEngine, MODEL_ID, errorText } = require("./lib/engine.js");

const PLUGIN_ID = "voice-desktop";
const SETTINGS_PAGE_ID = "settings";
const DEFAULT_ENABLED = ["en", "ru"];

/** Languages available in the local en-ru-uk TinyASR model. */
const LANGUAGES = [
  { code: "en", label: "English (US)", short: "EN", native: "English" },
  { code: "ru", label: "Русский", short: "RU", native: "Русский" },
  { code: "uk", label: "Українська", short: "UK", native: "Українська" },
];
const LANGUAGE_BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));
const AUTO_LANGUAGE = { code: "auto", label: "Auto (detect)", short: "AUTO", native: "Auto" };
const WAVE_COLS = 30;

function languageInfo(code) {
  if (code === "auto") return AUTO_LANGUAGE;
  return LANGUAGE_BY_CODE.get(code) || LANGUAGES[0];
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function mixHexColor(a, b, t) {
  const parse = (hex) => {
    const h = String(hex || "#808080").replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
    return [parseInt(full.slice(0, 2), 16) || 0, parseInt(full.slice(2, 4), 16) || 0, parseInt(full.slice(4, 6), 16) || 0];
  };
  const ca = parse(a);
  const cb = parse(b);
  const k = clamp01(t);
  const c = ca.map((v, i) => Math.round(v + (cb[i] - v) * k));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

function buildDotWave(history, phase, transcribing) {
  const cols = WAVE_COLS;
  const rows = 5;
  const width = 260;
  const height = 42;
  const cellW = 8.1;
  const cellH = 6.6;
  const offsetX = (width - cols * cellW) / 2 + cellW / 2;
  const offsetY = (height - rows * cellH) / 2 + cellH / 2;
  const shapes = [];
  for (let c = 0; c < cols; c++) {
    const a = clamp01(history[c] == null ? 0 : history[c]);
    let lit;
    if (transcribing) {
      lit = 0.16 + 0.62 * (0.5 + 0.5 * Math.sin(phase * 0.62 - c * 0.58));
    } else {
      const idle = 0.035 + 0.075 * (0.5 + 0.5 * Math.sin(phase * 0.46 - c * 0.36));
      lit = Math.max(a, idle);
    }
    for (let r = 0; r < rows; r++) {
      const d = Math.abs(r - 2);
      let intensity;
      if (transcribing) {
        intensity = d === 0 ? 0.28 + 0.45 * lit : Math.max(0, lit - (d === 1 ? 0.26 : 0.56)) * 0.95;
      } else {
        intensity = d === 0 ? 0.24 + 0.76 * lit : lit - (d === 1 ? 0.17 : 0.5);
      }
      if (intensity <= 0.05) continue;
      const t = clamp01(intensity);
      const radius = 1.15 + 0.78 * t;
      let fill;
      if (t < 0.32) fill = mixHexColor("#404049", "#777792", t / 0.32);
      else if (t < 0.68) fill = mixHexColor("#777792", "#f2f2f8", (t - 0.32) / 0.36);
      else fill = mixHexColor("#f2f2f8", d >= 1 ? "#ff6688" : "#ffffff", (t - 0.68) / 0.32);
      shapes.push({
        kind: "circle",
        center: [Number((offsetX + c * cellW).toFixed(2)), Number((offsetY + r * cellH).toFixed(2))],
        radius: Number(radius.toFixed(2)),
        fill,
      });
    }
  }
  return shapes;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes) {
  const len = bytes.length;
  let out = "";
  const chunk = 3 * 4096;
  for (let start = 0; start < len; start += chunk) {
    const end = Math.min(len, start + chunk);
    let part = "";
    for (let i = start; i < end; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < len;
      const has2 = i + 2 < len;
      const b1 = has1 ? bytes[i + 1] : 0;
      const b2 = has2 ? bytes[i + 2] : 0;
      part += B64_CHARS[b0 >> 2];
      part += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
      part += has1 ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : "=";
      part += has2 ? B64_CHARS[b2 & 63] : "=";
    }
    out += part;
  }
  return out;
}

const BRAILLE_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

function waveformLines(phase, level, mode, cells, lineCount) {
  const count = Math.max(4, Math.floor(cells || 18));
  const lines = Math.max(1, Math.floor(lineCount || 1));
  const rows = lines * 4;
  const cols = count * 2;
  const transcribing = mode === "transcribing";
  const energy = transcribing
    ? 0.62
    : Math.max(0.3, Math.min(1, 0.3 + Math.sqrt(Math.max(0, level) * 16) * 0.85));
  const amplitude = rows === 4 ? 0.65 + energy * 1.25 : 0.55 + energy * (rows * 0.36);
  const speed = transcribing ? 1.55 : 1.0;
  const t = phase * 0.42 * speed;
  const center = (rows - 1) / 2;
  const grids = [];
  for (let l = 0; l < lines; l++) {
    const chars = [];
    for (let c = 0; c < count; c++) {
      let mask = 0;
      for (let sub = 0; sub < 2; sub++) {
        const x = (c * 2 + sub + 0.5) / cols;
        const env = Math.pow(Math.sin(Math.PI * Math.max(0.001, Math.min(0.999, x))), 0.58);
        const wave =
          Math.sin(x * Math.PI * 4.3 - t * 1.9) * 0.72 +
          Math.sin(x * Math.PI * 9.2 + t * 1.15 + 0.7) * 0.34 +
          Math.sin(x * Math.PI * 15.0 - t * 0.8) * 0.12;
        const y = center + env * amplitude * wave;
        const thickness = transcribing ? 0.68 : 0.6 + energy * 0.28;
        for (let r = 0; r < 4; r++) {
          const gy = l * 4 + r;
          if (Math.abs(gy - y) <= thickness) mask |= BRAILLE_BITS[r][sub];
        }
      }
      chars.push(String.fromCharCode(0x2800 + mask));
    }
    grids.push(chars.join(""));
  }
  return grids;
}

function waveformText(phase, level, mode, cells) {
  return waveformLines(phase, level, mode, cells, 1)[0];
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const m = Math.floor(total / 60);
  const sec = String(total % 60).padStart(2, "0");
  return `${m}:${sec}`;
}

function versionAtLeast(current, target) {
  const a = String(current || "").match(/\d+/g);
  const b = String(target || "").match(/\d+/g);
  if (!a) return false;
  const pa = a.map((n) => Number(n));
  const pb = (b || []).map((n) => Number(n));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

function normalizeSettings(raw, preferred, migrate) {
  const stored = raw && typeof raw === "object" ? raw : {};
  const rawEnabled = Array.isArray(stored.enabled) ? stored.enabled : [];
  let enabled = LANGUAGES.map((l) => l.code).filter((code) => rawEnabled.includes(code));
  if (!enabled.length) {
    enabled = LANGUAGES.map((l) => l.code).filter((code) => DEFAULT_ENABLED.includes(code));
  }
  let active = typeof stored.active === "string" ? stored.active : "";
  const autoAllowed = enabled.length > 1;
  if (active !== "auto" && !enabled.includes(active)) {
    active = autoAllowed ? "auto" : enabled.includes(preferred) ? preferred : enabled[0];
  }
  if (migrate && autoAllowed) active = "auto";
  if (active === "auto" && !autoAllowed) active = enabled[0];
  return { active, enabled, v: 2 };
}

module.exports = plugin.defineWindow((ctx) => {
  const Process = ctx.GetService("Process");
  const Audio = ctx.GetService("Audio");
  const App = ctx.GetService("App");
  const Store = ctx.GetService("Store");
  const Composer = ctx.GetService("Composer");
  const Toast = ctx.GetService("Toast");
  const Layout = ctx.GetService("Layout");
  const I18n = ctx.GetService("I18n");
  const Console = ctx.GetService("Console");
  const Theme = ctx.GetService("Theme");
  const Images = ctx.GetService("Images");

  const options = ctx.options || {};
  const platform = ["windows", "macos", "linux"].includes(App.Platform) ? App.Platform : "linux";
  const dataDir = typeof App.PluginDataDir === "function" ? App.PluginDataDir() : "";
  const locale = typeof App.Locale === "function" ? String(App.Locale() || "") : "";
  const preferred = locale.toLowerCase().startsWith("ru") ? "ru" : "en";

  const t = (key, args) => I18n.T(key, args);
  const modKey = platform === "macos" ? "⌘⇧M" : "Ctrl+Shift+M";
  const supportsModernSlots = versionAtLeast(App.Version, "2.7.0");

  /** @type {StoreValue<{ active: string, enabled: string[] }>} */
  const settingsStore = Store.Value("settings", { active: "auto", enabled: DEFAULT_ENABLED.slice(), v: 2 });
  const rawStoredSettings = settingsStore.Get() || {};
  let settings = normalizeSettings(rawStoredSettings, preferred, rawStoredSettings.v !== 2);
  if (
    rawStoredSettings.v !== 2 ||
    settings.active !== rawStoredSettings.active ||
    settings.enabled.join(",") !== (rawStoredSettings.enabled || []).join(",")
  ) {
    settingsStore.Set(settings);
  }

  const changed = ctx.CreateSignal();
  let version = 0;
  /** @type {any} */ let micPillContribution = null;
  /** @type {any} */ let languagePillContribution = null;
  /** @type {any} */ let draftContribution = null;
  /** @type {any} */ let headerContribution = null;
  /** @type {any} */ let toolbarContribution = null;
  /** @type {any} */ let composerBeforeContribution = null;
  /** @type {any} */ let settingsContribution = null;

  /** @type {AudioCaptureHandle | null} */
  let capture = null;
  /** @type {{ mode: "idle" | "recording" | "transcribing" }} */
  let uiState = { mode: "idle" };
  let recordingMode = "toggle";
  let captureStartedAt = 0;
  let levelValue = 0;
  let levelPeak = 0;
  let ampHistory = new Array(WAVE_COLS).fill(0);
  /** @type {any} */ let levelUnsub = null;
  /** @type {any} */ let animTimer = null;
  let animTick = 0;
  /** @type {{ timer: any, holdStarted: boolean, stopOnUp: boolean } | null} */
  let holdCtx = null;

  function refreshContributions(list) {
    for (const contribution of list) {
      if (contribution && typeof contribution.Refresh === "function") {
        try {
          contribution.Refresh();
        } catch {
          // ignore
        }
      }
    }
  }

  function refresh() {
    version += 1;
    try {
      changed.Fire();
    } catch {
      // ignore
    }
    refreshContributions([
      micPillContribution,
      languagePillContribution,
      draftContribution,
      headerContribution,
      toolbarContribution,
      composerBeforeContribution,
      settingsContribution,
    ]);
  }

  function refreshVisual() {
    version += 1;
    try {
      changed.Fire();
    } catch {
      // ignore
    }
    refreshContributions([micPillContribution, draftContribution, headerContribution, toolbarContribution, composerBeforeContribution]);
  }

  function ensureAnimation() {
    if (animTimer) return;
    const delay = supportsModernSlots ? 0.065 : 0.085;
    const step = () => {
      animTimer = null;
      if (!capture && uiState.mode !== "transcribing") return;
      animTick += 1;
      if (capture) {
        const raw = Math.max(levelPeak, levelValue * 0.6);
        const sample = clamp01(Math.pow(Math.max(0, raw) * 5.2, 0.6));
        levelPeak = 0;
        levelValue *= 0.82;
        ampHistory.push(sample);
      } else {
        ampHistory.push(0);
      }
      while (ampHistory.length > WAVE_COLS) ampHistory.shift();
      refreshVisual();
      if (capture || uiState.mode === "transcribing") {
        try {
          animTimer = task.delay(delay, step);
        } catch {
          animTimer = null;
        }
      }
    };
    try {
      animTimer = task.delay(delay, step);
    } catch {
      animTimer = null;
    }
  }

  function stopAnimation() {
    if (animTimer) {
      try {
        animTimer.cancel();
      } catch {
        // ignore
      }
      animTimer = null;
    }
  }

  function releaseLevel() {
    if (levelUnsub) {
      try {
        levelUnsub();
      } catch {
        // ignore
      }
      levelUnsub = null;
    }
  }

  const engine = new TinyAsrEngine({
    ctx,
    Process,
    Console,
    App,
    Platform: platform,
    dataDir,
    options,
    onStatus: () => refresh(),
  });

  // ----- helpers -------------------------------------------------------------

  function showToast(title, description, variant, duration) {
    try {
      Toast.Show({
        title: title || t("voice"),
        description: description || undefined,
        variant: variant || "default",
        duration: typeof duration === "number" ? duration : 5,
      });
    } catch {
      // ignore toast failures
    }
  }

  function showError(description) {
    showToast(t("voice"), description, "error", 8);
  }

  function enabledLanguages() {
    return LANGUAGES.filter((l) => settings.enabled.includes(l.code));
  }

  function currentMode() {
    if (capture) return "recording";
    return uiState.mode;
  }

  function shortcutLabel() {
    return modKey;
  }

  // ----- settings ------------------------------------------------------------

  function saveSettings(next) {
    settings = normalizeSettings(Object.assign({}, next, { v: 2 }), preferred, false);
    settingsStore.Set(settings);
    refresh();
  }

  function setLanguage(code) {
    if (code !== "auto" && !settings.enabled.includes(code)) return;
    if (code === "auto" && settings.enabled.length < 2) return;
    if (settings.active === code) return;
    saveSettings({ active: code, enabled: settings.enabled.slice() });
  }

  function cycleLanguage() {
    const list = enabledLanguages();
    if (!list.length) return;
    const codes = list.length > 1 ? ["auto", ...list.map((l) => l.code)] : [list[0].code];
    if (codes.length < 2) return;
    const idx = codes.indexOf(settings.active);
    const next = codes[(idx + 1) % codes.length];
    saveSettings({ active: next, enabled: settings.enabled.slice() });
  }

  function setLanguageEnabled(code, on) {
    if (!LANGUAGE_BY_CODE.has(code)) return;
    const has = settings.enabled.includes(code);
    if (on && !has) {
      const enabled = LANGUAGES.map((l) => l.code).filter((c) => c === code || settings.enabled.includes(c));
      saveSettings({ active: settings.active, enabled });
      return;
    }
    if (!on && has) {
      if (settings.enabled.length <= 1) {
        showToast(t("voice"), t("atLeastOneLanguage"), "default", 4);
        // Re-render so a checkbox the user just clicked snaps back.
        refresh();
        return;
      }
      const enabled = LANGUAGES.map((l) => l.code).filter((c) => c !== code && settings.enabled.includes(c));
      let active = settings.active;
      if (enabled.length > 1) {
        if (active !== "auto" && !enabled.includes(active)) active = "auto";
      } else {
        active = enabled[0];
      }
      saveSettings({ active, enabled });
    }
  }

  // ----- engine lifecycle ----------------------------------------------------

  function prepareEngine() {
    if (engine.disposed) return;
    const p = engine.prepare();
    if (p && typeof p.catch === "function") {
      p.catch(() => {
        // status already carries the error; the settings page and toast show it
      });
    }
  }

  function retryEngine() {
    engine.reset();
    refresh();
    prepareEngine();
  }

  // ----- recording / transcription ------------------------------------------

  async function startRecording(mode) {
    if (!Composer.Active()) {
      showToast(t("voice"), t("noComposer"), "default", 4);
      return;
    }
    if (capture) return;
    if (uiState.mode === "transcribing") return;
    try {
      const handle = await Audio.StartCaptureAsync({
        sampleRate: 16000,
        channels: 1,
        format: "wav",
        maxSeconds: 300,
      });
      if (!handle) {
        showError(t("micUnavailable"));
        return;
      }
      capture = handle;
      recordingMode = mode === "hold" ? "hold" : "toggle";
      captureStartedAt = Date.now();
      levelValue = 0;
      levelPeak = 0;
      ampHistory = new Array(WAVE_COLS).fill(0);
      releaseLevel();
      try {
        if (handle.Level && typeof handle.Level.Connect === "function") {
          levelUnsub = handle.Level.Connect((value) => {
            const v = Number(value);
            if (Number.isFinite(v)) {
              const c = clamp01(v);
              levelValue = Math.max(levelValue, c);
              levelPeak = Math.max(levelPeak, c);
            }
          });
        }
      } catch {
        levelUnsub = null;
      }
      uiState = { mode: "recording" };
      ensureAnimation();
      refresh();
    } catch (error) {
      showError(t("micError", { error: errorText(error) }));
      return;
    }
    if (!engine.isReady() && engine.status.stage !== "error") prepareEngine();
  }

  function cancelRecording() {
    const handle = capture;
    capture = null;
    holdCtx = null;
    releaseLevel();
    stopAnimation();
    if (handle) {
      try {
        handle.Cancel();
      } catch {
        // ignore
      }
    }
    recordingMode = "toggle";
    uiState = { mode: "idle" };
    refresh();
  }

  async function stopAndTranscribe() {
    const handle = capture;
    capture = null;
    holdCtx = null;
    releaseLevel();
    stopAnimation();
    if (!handle) {
      uiState = { mode: "idle" };
      refresh();
      return;
    }
    uiState = { mode: "transcribing" };
    ensureAnimation();
    refresh();

    let wav = null;
    try {
      wav = await handle.StopAsync();
    } catch (error) {
      stopAnimation();
      uiState = { mode: "idle" };
      refresh();
      showError(t("micError", { error: errorText(error) }));
      return;
    }
    if (!wav || wav.length < 80) {
      stopAnimation();
      uiState = { mode: "idle" };
      refresh();
      showToast(t("voice"), t("noSpeech"), "default", 3);
      return;
    }

    try {
      prepareEngine();
      await engine.prepare();
      const audioB64 = encodeBase64(wav);
      const language = settings.active;
      const enabledCodes = settings.enabled.slice();
      const result = await engine.transcribeBase64(audioB64, language, enabledCodes);
      const text = String((result && result.text) || "").trim();
      if (!text) {
        showToast(t("voice"), t("noSpeech"), "default", 3);
      } else {
        Composer.InsertText(text);
        try {
          Composer.Focus();
        } catch {
          // ignore
        }
      }
    } catch (error) {
      showError(t("transcribeError", { error: errorText(error) }));
    } finally {
      stopAnimation();
      recordingMode = "toggle";
      uiState = { mode: "idle" };
      refresh();
    }
  }

  async function toggleRecording() {
    if (uiState.mode === "transcribing") return;
    if (capture) {
      await stopAndTranscribe();
      return;
    }
    await startRecording("toggle");
  }

  function toggleRecordingSafe() {
    toggleRecording().catch((error) => showError(errorText(error)));
  }

  // Mic button press logic: a short click toggles recording; holding starts recording
  // while the pointer is down and stops on release (push-to-talk).
  function handleMicPointerDown() {
    if (uiState.mode === "transcribing") return;
    if (holdCtx) return;
    if (capture) {
      holdCtx = { timer: null, holdStarted: false, stopOnUp: true };
      return;
    }
    const entry = { timer: null, holdStarted: false, stopOnUp: false };
    holdCtx = entry;
    try {
      entry.timer = task.delay(0.26, () => {
        if (holdCtx !== entry) return;
        entry.timer = null;
        entry.holdStarted = true;
        startRecording("hold").catch((error) => showError(errorText(error)));
      });
    } catch {
      entry.timer = null;
    }
  }

  function handleMicPointerUp() {
    const entry = holdCtx;
    holdCtx = null;
    if (!entry) return;
    if (entry.timer) {
      try {
        entry.timer.cancel();
      } catch {
        // ignore
      }
      entry.timer = null;
    }
    if (entry.holdStarted || entry.stopOnUp) {
      if (capture) {
        stopAndTranscribe().catch((error) => showError(errorText(error)));
      }
      return;
    }
    startRecording("toggle").catch((error) => showError(errorText(error)));
  }

  // ----- UI builders ---------------------------------------------------------

  function stageDetailText() {
    const st = engine.status;
    if (st.stage === "ready") {
      return t("engineDetail", { model: st.model || MODEL_ID, python: st.pythonVersion || "3.12" });
    }
    if (st.stage === "checking") return t("engineStageChecking");
    if (st.stage === "installing") return st.detail || t("engineStageInstalling");
    if (st.stage === "starting") return t("engineStageStarting");
    if (st.stage === "loading_model") return t("engineStageLoading");
    if (st.stage === "error") return st.error || t("engineError");
    return t("engineIdle");
  }

  function micPillView() {
    const mode = currentMode();
    const st = engine.status.stage;
    const lang = languageInfo(settings.active);
    const recording = mode === "recording";
    const title = recording
      ? t("stopHint", { key: shortcutLabel() })
      : st === "ready"
        ? t("startHint", { language: lang.label, key: shortcutLabel() })
        : t("preparingHint", { key: shortcutLabel() });
    if (recording) {
      const wave = waveformText(animTick, levelValue, "recording", 8);
      return {
        label: `${wave} ${formatElapsed(Date.now() - captureStartedAt)}`,
        icon: "stop",
        tone: "danger",
        title,
      };
    }
    if (mode === "transcribing") {
      const wave = waveformText(animTick, 0, "transcribing", 8);
      return { label: `${wave} ${t("transcribingShort")}`, icon: "mic", tone: "accent", title: t("transcribingHint") };
    }
    if (st === "error") {
      return {
        label: `${t("voice")} · ${t("engineErrorShort")}`,
        icon: "mic",
        tone: "danger",
        title: engine.status.error || t("engineError"),
      };
    }
    if (st !== "ready") {
      return {
        label: `${t("voice")} · ${t("preparingShort")}`,
        icon: "mic",
        title,
      };
    }
    return {
      label: `${t("voice")} · ${lang.short}`,
      icon: "mic",
      title,
    };
  }

  function languagePillView() {
    const mode = currentMode();
    const lang = languageInfo(settings.active);
    const rows = [];
    rows.push({
      id: "toggle",
      label: mode === "recording" ? t("stopRecording") : t("startDictation"),
      icon: mode === "recording" ? "stop" : "mic",
      detail: shortcutLabel(),
      run: () => {
        toggleRecordingSafe();
      },
    });
    if (enabledLanguages().length > 1) {
      rows.push({
        id: "lang-auto",
        label: t("autoLanguage"),
        detail: settings.active === "auto" ? t("active") : undefined,
        run: () => setLanguage("auto"),
      });
    }
    for (const language of enabledLanguages()) {
      const active = language.code === settings.active;
      rows.push({
        id: `lang-${language.code}`,
        label: language.label,
        detail: active ? t("active") : undefined,
        run: () => setLanguage(language.code),
      });
    }
    rows.push({
      id: "settings",
      label: t("openSettings"),
      run: () => {
        try {
          Layout.OpenSettings(SETTINGS_PAGE_ID);
        } catch {
          // ignore
        }
      },
    });
    return {
      label: `${lang.short} ▾`,
      title: `${t("chooseLanguage")} · ${lang.label}`,
      rows,
    };
  }

  function resolveColor(token, fallback) {
    try {
      const value = Theme.Resolve(token);
      if (typeof value === "string" && value) return value;
    } catch {
      // ignore
    }
    return fallback;
  }

  function micButtonSrc(recording) {
    const fg = recording ? "#e5484d" : "#9a9a9a";
    const inner = recording
      ? `<rect x="8.2" y="8.2" width="7.6" height="7.6" rx="1.8" fill="${fg}"/>`
      : `<rect x="9" y="3.6" width="6" height="10" rx="3" fill="none" stroke="${fg}" stroke-width="1.7"/><path d="M5.8 11.2a6.2 6.2 0 0 0 12.4 0" fill="none" stroke="${fg}" stroke-width="1.7" stroke-linecap="round"/><path d="M12 17.4v2.7" fill="none" stroke="${fg}" stroke-width="1.7" stroke-linecap="round"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24">${inner}</svg>`;
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function micSurface(view, key, size, recording) {
    const help = recording
      ? t("stopHint", { key: shortcutLabel() })
      : t("startHint", { language: languageInfo(settings.active).label, key: shortcutLabel() });
    const fg = recording ? "#e5484d" : "#9a9a9a";
    const svg = recording
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24"><rect x="8.2" y="8.2" width="7.6" height="7.6" rx="1.8" fill="${fg}"/></svg>`
      : `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24"><rect x="9" y="3.6" width="6" height="10" rx="3" fill="none" stroke="${fg}" stroke-width="1.7"/><path d="M5.8 11.2a6.2 6.2 0 0 0 12.4 0" fill="none" stroke="${fg}" stroke-width="1.7" stroke-linecap="round"/><path d="M12 17.4v2.7" fill="none" stroke="${fg}" stroke-width="1.7" stroke-linecap="round"/></svg>`;
    let imageId = null;
    try {
      imageId = Images.FromSvg(svg);
    } catch {
      imageId = null;
    }
    return ui.surface({
      key,
      image: imageId || undefined,
      src: imageId ? undefined : (recording ? "icons/stop-red.svg" : "icons/mic-line-light.svg"),
      w: size,
      h: size,
      radius: Math.round(size / 2),
      label: help,
      help,
      onPointerDown: view.Handler((event) => {
        if (event && event.button && event.button !== "left") return;
        handleMicPointerDown();
      }),
      onPointerUp: view.Handler((event) => {
        if (event && event.button && event.button !== "left") return;
        handleMicPointerUp();
      }),
    });
  }

  function renderRecordingBar(view) {
    const transcribing = currentMode() === "transcribing";
    const waveLines = waveformLines(animTick, levelValue, transcribing ? "transcribing" : "recording", 24, 2);
    const waveNode = supportsModernSlots
      ? ui.canvas({
          key: "voice-wave-canvas",
          w: 260,
          h: 42,
          viewBox: [260, 42],
          shapes: buildDotWave(ampHistory, animTick, transcribing),
        })
      : ui.col({ key: "voice-wave-wrap", grow: 1, minW: 0, align: "center", justify: "center", gap: 0 }, [
          ui.text(waveLines[0], {
            key: "voice-wave-1",
            size: 17,
            lineHeight: 13,
            mono: true,
            color: transcribing ? "text-weak" : "text-strong",
            noWrap: true,
          }),
          ui.text(waveLines[1], {
            key: "voice-wave-2",
            size: 17,
            lineHeight: 13,
            mono: true,
            color: transcribing ? "text-weak" : "text-strong",
            noWrap: true,
          }),
        ]);
    return ui.row(
      { key: "voice-mobile-bar", w: "full", maxW: 760, align: "center", gap: 10, px: 12, py: 8, fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 16 },
      [
        ui.iconButton({
          key: "voice-cancel-btn",
          icon: "x",
          variant: "ghost",
          size: "small",
          label: t("cancelRecording"),
          help: t("cancelRecording"),
          onPress: view.Handler(() => cancelRecording()),
        }),
        ui.box({ key: "voice-wave-wrap", grow: 1, minW: 0, align: "center", justify: "center" }, [waveNode]),
        transcribing
          ? ui.loader({ key: "voice-transcribing-spin", size: 14 })
          : ui.text(formatElapsed(Date.now() - captureStartedAt), {
              key: "voice-timer",
              size: 12,
              mono: true,
              color: "text-weak",
            }),
        transcribing
          ? ui.text(t("transcribingShort"), { key: "voice-transcribing-label", size: 12, color: "text-weak", noWrap: true })
          : ui.iconButton({
              key: "voice-stop-btn",
              icon: "stop",
              variant: "danger",
              size: "small",
              label: t("stopRecording"),
              help: t("stopHint", { key: shortcutLabel() }),
              onPress: view.Handler(() => {
                stopAndTranscribe().catch((error) => showError(errorText(error)));
              }),
            }),
      ],
    );
  }

  function renderDraftButton(view) {
    return view.Memo("voice-draft", `v${version}`, () => {
      const mode = currentMode();
      if (mode !== "recording" && mode !== "transcribing") return null;
      return ui.row({ key: "voice-draft-row", w: "full", justify: "center", mt: 8 }, [renderRecordingBar(view)]);
    });
  }

  function renderBeforeComposer(view) {
    return view.Memo("voice-before", `v${version}`, () => {
      const mode = currentMode();
      if (mode !== "recording" && mode !== "transcribing") return null;
      return ui.row({ key: "voice-before-row", w: "full", justify: "center", mb: 8 }, [renderRecordingBar(view)]);
    });
  }

  function renderHeaderMic(view, props) {
    return view.Memo("voice-header", `v${version}`, () => {
      const mode = currentMode();
      const recording = mode === "recording";
      const transcribing = mode === "transcribing";
      const sid = props && props.sessionId ? String(props.sessionId) : "session";
      const children = [micSurface(view, `voice-header-mic-${sid}`, 24, recording)];
      if (recording) {
        children.push(
          ui.text(waveformText(animTick, levelValue, "recording", 7), {
            key: `voice-header-wave-${sid}`,
            size: 14,
            lineHeight: 14,
            mono: true,
            color: "status-danger",
            noWrap: true,
          }),
        );
        children.push(
          ui.text(formatElapsed(Date.now() - captureStartedAt), {
            key: `voice-header-time-${sid}`,
            size: 11,
            mono: true,
            color: "text-weak",
          }),
        );
      } else if (transcribing) {
        children.push(
          ui.text(waveformText(animTick, 0, "transcribing", 7), {
            key: `voice-header-wave-${sid}`,
            size: 14,
            lineHeight: 14,
            mono: true,
            color: "text-weak",
            noWrap: true,
          }),
        );
      }
      return ui.row({ key: `voice-header-row-${sid}`, align: "center", gap: 6 }, children);
    });
  }

  function renderToolbarMic(view) {
    return view.Memo("voice-toolbar", `v${version}`, () => {
      const recording = currentMode() === "recording";
      return micSurface(view, "voice-toolbar-mic", 26, recording);
    });
  }

  function renderSettings(view) {
    return view.Memo("voice-settings", `v${version}`, () => {
      const st = engine.status;
      const enabledSet = new Set(settings.enabled);
      const options = [
        { value: "auto", label: t("autoLanguage") },
        ...enabledLanguages().map((l) => ({ value: l.code, label: l.label })),
      ];
      const statusLabel =
        st.stage === "ready"
          ? t("engineReady")
          : st.stage === "error"
            ? t("engineError")
            : t("enginePreparing");
      const statusColor =
        st.stage === "ready" ? "status-success" : st.stage === "error" ? "status-danger" : "text-strong";

      const children = [
        ui.col({ key: "voice-settings-active", gap: 8 }, [
          ui.text(t("activeLanguage"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(t("activeLanguageDescription"), { size: 12, color: "text-weak", wrap: true }),
          ui.select({
            key: "voice-settings-active-select",
            w: 260,
            value: settings.active,
            options,
            onChange: view.Handler((event) => setLanguage(event && event.value)),
          }),
        ]),
        ui.divider({ key: "voice-settings-div-1" }),
        ui.col({ key: "voice-settings-languages", gap: 10 }, [
          ui.text(t("languages"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(t("languagesDescription"), { size: 12, color: "text-weak", wrap: true }),
          ...LANGUAGES.map((language) =>
            ui.checkbox({
              key: `voice-lang-${language.code}`,
              text: language.label,
              description: language.native !== language.label ? language.native : undefined,
              checked: enabledSet.has(language.code),
              disabled: enabledSet.has(language.code) && settings.enabled.length <= 1,
              onChange: view.Handler((event) => setLanguageEnabled(language.code, Boolean(event && event.checked))),
            }),
          ),
        ]),
        ui.divider({ key: "voice-settings-div-2" }),
        ui.col({ key: "voice-settings-engine", gap: 8 }, [
          ui.text(t("engine"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.row({ key: "voice-settings-engine-status", gap: 8, align: "center", wrap: true }, [
            ui.text(statusLabel, { size: 12, weight: "semibold", color: statusColor }),
            ui.text(stageDetailText(), {
              size: 12,
              color: st.stage === "error" ? "status-danger" : "text-weak",
              wrap: true,
              selectable: true,
            }),
          ]),
          ...(st.stage === "error" && st.error && st.error !== stageDetailText()
            ? [
                ui.text(st.error, {
                  key: "voice-settings-engine-error",
                  size: 12,
                  mono: true,
                  color: "status-danger",
                  wrap: true,
                  selectable: true,
                }),
              ]
            : []),
          ui.row({ key: "voice-settings-engine-actions", gap: 8, align: "center", mt: 4 }, [
            ui.button({
              key: "voice-settings-retry",
              text: t("retry"),
              size: "small",
              onPress: view.Handler(() => retryEngine()),
            }),
          ]),
        ]),
        ui.divider({ key: "voice-settings-div-3" }),
        ui.text(t("shortcutHint", { key: shortcutLabel() }), {
          key: "voice-settings-shortcut",
          size: 12,
          color: "text-weak",
          wrap: true,
        }),
      ];

      return ui.col(
        { key: "voice-settings-root", w: "full", maxW: 720, gap: 16, pb: 24 },
        children,
      );
    });
  }

  // ----- contributions -------------------------------------------------------

  if (supportsModernSlots) {
    try {
      toolbarContribution = ctx.AddSlot({
        id: "toolbar",
        at: "composer.toolbar",
        order: 20,
        render: (view) => renderToolbarMic(view),
      });
    } catch {
      toolbarContribution = null;
    }
    try {
      composerBeforeContribution = ctx.AddSlot({
        id: "before",
        at: "composer.before",
        order: 20,
        render: (view) => renderBeforeComposer(view),
      });
    } catch {
      composerBeforeContribution = null;
    }
  }

  // Legacy fallback for OpenCode Desktop 2.6.x (no composer.toolbar / composer.before).
  // Inline composer mic and session recording bar need Desktop 2.7.0+.
  if (!toolbarContribution) {
    try {
      headerContribution = ctx.AddSlot({
        id: "header",
        at: "session.header",
        order: 25,
        render: (view, props) => renderHeaderMic(view, props),
      });
    } catch {
      headerContribution = null;
    }
  }
  if (!composerBeforeContribution) {
    try {
      draftContribution = ctx.AddSlot({
        id: "draft",
        at: "new-session.composer.after",
        order: 20,
        render: (view) => renderDraftButton(view),
      });
    } catch {
      draftContribution = null;
    }
  }
  if (!toolbarContribution) {
    try {
      languagePillContribution = ctx.AddComposerPill({
        id: "language",
        order: 21,
        show: () => languagePillView(),
      });
    } catch {
      languagePillContribution = null;
    }
  }

  settingsContribution = ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: t("settings"),
    description: t("settingsDescription"),
    icon: "mic",
    render: (view) => renderSettings(view),
  });

  ctx.AddCommand({
    id: "toggle",
    title: t("commandToggle"),
    description: t("commandToggleDescription"),
    keywords: "voice speech microphone dictation tinyasr transcribe whisper record english russian",
    group: t("voice"),
    section: "prompt",
    bind: "mod+shift+m",
    editable: true,
    run: () => {
      toggleRecording().catch((error) => showError(errorText(error)));
    },
  });

  ctx.AddCommand({
    id: "settings",
    title: t("commandSettings"),
    keywords: "voice speech tinyasr language russian english settings",
    group: t("voice"),
    run: () => {
      try {
        Layout.OpenSettings(SETTINGS_PAGE_ID);
      } catch {
        // ignore
      }
    },
  });

  ctx.AddCommand({
    id: "language",
    title: t("commandLanguage"),
    keywords: "voice speech tinyasr language russian english choose switch",
    group: t("voice"),
    run: () => cycleLanguage(),
  });

  ctx.AddCommand({
    id: "prepare",
    title: t("commandRetry"),
    keywords: "voice speech tinyasr install prepare runtime model",
    group: t("voice"),
    run: () => retryEngine(),
  });

  // Keep localized chrome in sync with the app language.
  I18n.Changed.Connect(() => refresh());

  ctx.Disposing.Connect(() => {
    holdCtx = null;
    stopAnimation();
    releaseLevel();
    if (capture) {
      try {
        capture.Cancel();
      } catch {
        // ignore
      }
      capture = null;
    }
    engine.dispose();
  });

  // Warm up in the background so the first click is fast.
  prepareEngine();
});
