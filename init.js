// Voice Input (TinyASR) — GUI plugin for OpenCode Desktop.
//
// Adds mic controls (hold-to-talk and click-to-toggle), a mobile-style recording bar
// with a live animated waveform, composer pills, a session-header mic button, a
// settings page, and palette commands. Recorded audio is transcribed locally by
// TinyASR and inserted into the active prompt using documented OpenCode Desktop APIs.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const { TinyAsrEngine, MODEL_ID, errorText } = require("./lib/engine.js");
const { PACKS, LANGUAGES, LANGUAGE_BY_CODE, languageByCode, packsForLanguages, formatBytes } = require("./lib/languages.js");

const PLUGIN_ID = "voice-desktop";
const SETTINGS_PAGE_ID = "settings";
const DEFAULT_ENABLED = ["en", "ru"];

const AUTO_LANGUAGE = { code: "auto", label: "Auto (detect)", short: "AUTO", native: "Auto" };
const SETTINGS_VERSION = 4;
const DEFAULT_SHORTCUT = "mod+shift+m";
const DEFAULT_INTERACTION = "both";

function languageInfo(code) {
  if (code === "auto") return AUTO_LANGUAGE;
  const entry = languageByCode(code) || LANGUAGES[0];
  return { code: entry.code, label: entry.label, short: entry.code.toUpperCase(), native: entry.label, pack: entry.pack };
}

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

const WAVE_STEP_X = 4.5;
const WAVE_DEFS = [
  { freq: 2.2, speed: 2.3, ampMul: 1.0, phase: 0.0, alpha: 0.95, radius: 1.25 },
  { freq: 2.2, speed: 2.3, ampMul: 1.0, phase: Math.PI, alpha: 0.72, radius: 1.15 },
  { freq: 2.9, speed: -1.8, ampMul: 0.8, phase: 1.2, alpha: 0.62, radius: 1.1 },
  { freq: 1.6, speed: -1.1, ampMul: 0.58, phase: 2.5, alpha: 0.42, radius: 1.0 },
  { freq: 3.4, speed: 1.4, ampMul: 0.45, phase: 4.1, alpha: 0.34, radius: 0.95 },
];

function buildBraidedWave(sec, level, transcribing) {
  const width = 340;
  const height = 44;
  const centerY = height / 2;
  const maxAmp = height * 0.38;
  const visualAmp = transcribing ? Math.max(0.025, 0.055 + 0.02 * Math.sin(sec * 2.2)) : Math.max(0.025, clamp01(level));
  const bright = transcribing ? 0.28 : 0.35 + 0.65 * Math.min(1, Math.max(0, level) * 1.4);
  const cols = Math.max(2, Math.floor(width / WAVE_STEP_X));
  const offsetX = (width - (cols - 1) * WAVE_STEP_X) / 2;
  const shapes = [];
  for (let i = 0; i < cols; i++) {
    const x = offsetX + i * WAVE_STEP_X;
    const t = i / (cols - 1);
    const env = Math.pow(Math.max(0, Math.sin(Math.PI * t)), 1.5);
    const fadeIn = Math.min(1, t / 0.15);
    const fadeOut = Math.min(1, (1 - t) / 0.15);
    const edgeFade = Math.max(0, Math.min(fadeIn, fadeOut));
    const mask = edgeFade * edgeFade * (3 - 2 * edgeFade);
    for (const wdef of WAVE_DEFS) {
      const y = centerY + Math.sin(t * Math.PI * 2 * wdef.freq + sec * wdef.speed + wdef.phase) * maxAmp * wdef.ampMul * visualAmp * env;
      const alpha = clamp01(wdef.alpha * bright * (0.35 + 0.65 * mask));
      if (alpha < 0.015) continue;
      const ahex = Math.round(alpha * 255).toString(16).padStart(2, "0");
      shapes.push({
        kind: "circle",
        center: [Number(x.toFixed(2)), Number(y.toFixed(2))],
        radius: wdef.radius,
        fill: "#ffffff" + ahex,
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

function packCountText(count, preferred) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (preferred === "ru") {
    const mod10 = n % 10;
    const mod100 = n % 100;
    let word = "пакетов";
    if (mod10 === 1 && mod100 !== 11) word = "пакет";
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) word = "пакета";
    return `${n} ${word}`;
  }
  return `${n} ${n === 1 ? "pack" : "packs"}`;
}

function normalizeShortcut(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (!raw) return "";
  const parts = raw.split("+").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return "";
  const mods = new Set(["mod", "ctrl", "control", "alt", "option", "shift", "cmd", "meta", "super"]);
  const key = parts[parts.length - 1];
  if (!/^(?:[a-z0-9]|f[1-9]|f1[0-2]|space|enter|tab|escape|backspace|delete|left|right|up|down|pageup|pagedown|home|end|comma|period|slash)$/.test(key)) return "";
  const modParts = parts.slice(0, -1);
  if (!modParts.length || !modParts.every((m) => mods.has(m))) return "";
  const norm = modParts.map((m) => ({ control: "ctrl", option: "alt", cmd: "super", meta: "super" }[m] || m));
  return Array.from(new Set(norm)).concat(key).join("+");
}

function formatShortcutLabel(bind, platform) {
  const norm = normalizeShortcut(bind) || DEFAULT_SHORTCUT;
  const parts = norm.split("+");
  const key = parts.pop();
  const mods = parts.map((m) => {
    if (platform === "macos") {
      return { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", super: "⌘" }[m] || m;
    }
    return { mod: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Win" }[m] || m;
  });
  const k = key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
  return platform === "macos" ? mods.join("") + k : mods.concat(k).join("+");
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
  const shortcut = normalizeShortcut(stored.shortcut) || DEFAULT_SHORTCUT;
  const interactionMode = ["both", "toggle", "hold"].includes(stored.interactionMode) ? stored.interactionMode : DEFAULT_INTERACTION;
  return { active, enabled, shortcut, interactionMode, v: SETTINGS_VERSION };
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
  const Commands = ctx.GetService("Commands");

  const options = ctx.options || {};
  const platform = ["windows", "macos", "linux"].includes(App.Platform) ? App.Platform : "linux";
  const dataDir = typeof App.PluginDataDir === "function" ? App.PluginDataDir() : "";
  const locale = typeof App.Locale === "function" ? String(App.Locale() || "") : "";
  const preferred = locale.toLowerCase().startsWith("ru") ? "ru" : "en";

  const t = (key, args) => I18n.T(key, args);
  const modKey = platform === "macos" ? "⌘⇧M" : "Ctrl+Shift+M";
  const supportsModernSlots = versionAtLeast(App.Version, "2.7.0");

  /** @type {StoreValue<{ active: string, enabled: string[] }>} */
  const settingsStore = Store.Value("settings", { active: "auto", enabled: DEFAULT_ENABLED.slice(), v: SETTINGS_VERSION });
  const rawStoredSettings = settingsStore.Get() || {};
  let settings = normalizeSettings(rawStoredSettings, preferred, !rawStoredSettings.v || rawStoredSettings.v < 2);
  if (
    rawStoredSettings.v !== SETTINGS_VERSION ||
    settings.active !== rawStoredSettings.active ||
    settings.enabled.join(",") !== (rawStoredSettings.enabled || []).join(",") ||
    settings.shortcut !== rawStoredSettings.shortcut ||
    settings.interactionMode !== rawStoredSettings.interactionMode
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
  let toolbarSig = null;
  let toolbarSlotEnabled = false;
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
  let rawLevel = 0;
  /** @type {any} */ let levelUnsub = null;
  const languageSearch = ctx.CreateEditor("");
  let toggleCommandContribution = null;
  let shortcutCapturing = false;
  let shortcutDraft = "";
  let shortcutModPreview = "";
  let downloadState = { running: false, packs: [], index: 0, totalPacks: 0, pack: "", percent: 0, bytes: 0, total: 0, overall: 0, error: "" };
  let lastProgressRefresh = 0;
  let transcribeToken = 0;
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

  let toolbarGeneration = 0;
  function registerToolbarSlot() {
    if (!toolbarSlotEnabled) return;
    const previous = toolbarContribution;
    let next = null;
    toolbarGeneration += 1;
    try {
      next = ctx.AddSlot({
        id: `toolbar-${toolbarGeneration}`,
        at: "composer.toolbar",
        order: 20,
        render: (view) => renderToolbarMic(view),
      });
    } catch {
      next = null;
    }
    if (next) {
      toolbarContribution = next;
      if (previous && typeof previous.Withdraw === "function") {
        try {
          previous.Withdraw();
        } catch {
          // ignore
        }
      }
    } else {
      // Keep the previous button mounted if adding a replacement failed.
      toolbarContribution = previous;
    }
  }

  // Desktop 2.7's composer.toolbar slot does not re-evaluate its render memo on
  // Contribution.Refresh(), so re-register the slot when its visual state changes.
  function syncToolbarSlot() {
    if (!toolbarSlotEnabled) return;
    const sig = `${currentMode()}|${settings.active}|${settings.shortcut}|${engine.status.stage}`;
    if (sig === toolbarSig && toolbarContribution) return;
    toolbarSig = sig;
    registerToolbarSlot();
  }

  function refresh() {
    version += 1;
    try {
      changed.Fire();
    } catch {
      // ignore
    }
    syncToolbarSlot();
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
    refreshContributions([micPillContribution, draftContribution, headerContribution, composerBeforeContribution]);
  }

  function ensureAnimation() {
    if (animTimer) return;
    const delay = supportsModernSlots ? 0.033 : 0.085;
    const step = () => {
      animTimer = null;
      if (!capture && uiState.mode !== "transcribing") return;
      animTick += 1;
      const rawRms = capture ? Math.max(0, levelPeak) : 0;
      // AudioCaptureHandle.Level fires at ~20 Hz; decay the peak per frame instead
      // of clearing it so one quiet frame between events does not collapse the wave.
      levelPeak *= 0.84;
      rawLevel = rawRms;
      // Host captures are normalized to full scale: real speech on typical
      // laptop mics measures ~0.003–0.015 RMS (quiet room ~0.0004), so use a
      // matching noise floor / speech ceiling rather than web-audio int8 units.
      const noiseFloor = 0.0009;
      const maxRms = 0.0115;
      const norm = clamp01((rawRms - noiseFloor) / (maxRms - noiseFloor));
      const targetAmp = Math.pow(norm, 0.55);
      const attack = 0.38;
      const release = 0.09;
      const k = targetAmp > levelValue ? attack : release;
      levelValue += (targetAmp - levelValue) * k;
      if (levelValue < 0.0005) levelValue = 0;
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
    return formatShortcutLabel(settings.shortcut, platform);
  }

  // ----- settings ------------------------------------------------------------

  function saveSettings(next) {
    const prevShortcut = settings.shortcut;
    settings = normalizeSettings(Object.assign({}, settings, next, { v: SETTINGS_VERSION }), preferred, false);
    settingsStore.Set(settings);
    if (settings.shortcut !== prevShortcut) registerToggleCommand();
    refresh();
  }

  const MODIFIER_KEY_NAMES = new Set([
    "shift", "control", "ctrl", "alt", "option", "altgraph", "meta", "command", "cmd", "super", "os",
  ]);

  function shortcutKeyToken(rawKey) {
    const key = String(rawKey || "");
    const low = key.toLowerCase();
    if (low === " " || low === "space" || low === "spacebar") return "space";
    if (low === "enter" || low === "return") return "enter";
    if (low === "escape" || low === "esc") return "escape";
    if (low === "backspace") return "backspace";
    if (low === "delete") return "delete";
    if (low === "tab") return "tab";
    if (low === "arrowup" || low === "up") return "up";
    if (low === "arrowdown" || low === "down") return "down";
    if (low === "arrowleft" || low === "left") return "left";
    if (low === "arrowright" || low === "right") return "right";
    if (low === "pageup") return "pageup";
    if (low === "pagedown") return "pagedown";
    if (low === "home") return "home";
    if (low === "end") return "end";
    if (key === ",") return "comma";
    if (key === ".") return "period";
    if (key === "/") return "slash";
    if (/^[a-z0-9]$/i.test(key)) return low;
    if (/^f([1-9]|1[0-2])$/i.test(key)) return low;
    return "";
  }

  function shortcutModsFromEvent(event) {
    const mods = [];
    const mac = platform === "macos";
    const primary = mac ? Boolean(event.meta) : Boolean(event.ctrl);
    if (primary) mods.push("mod");
    if (mac && event.ctrl) mods.push("ctrl");
    if (event.alt) mods.push("alt");
    if (event.shift) mods.push("shift");
    if (!mac && event.meta) mods.push("super");
    return mods;
  }

  function shortcutModsPreviewFromEvent(event) {
    return shortcutModsFromEvent(event).join("+");
  }

  function formatModsPreview(modsCsv) {
    const parts = String(modsCsv || "")
      .split("+")
      .filter(Boolean)
      .map((m) => {
        if (platform === "macos") return { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", super: "⌘" }[m] || m;
        return { mod: "Ctrl", ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Win" }[m] || m;
      });
    return platform === "macos" ? parts.join("") : parts.join("+");
  }

  function shortcutPreviewText() {
    if (shortcutModPreview) return formatModsPreview(shortcutModPreview) + " + …";
    if (shortcutDraft) {
      const normalized = normalizeShortcut(shortcutDraft);
      return normalized ? formatShortcutLabel(normalized, platform) : shortcutDraft.toUpperCase();
    }
    return t("shortcutPressPlaceholder");
  }

  function shortcutRecorderLabel() {
    if (!shortcutCapturing) return shortcutLabel();
    return shortcutPreviewText();
  }

  function escapeSvgText(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shortcutRecorderSvg() {
    const capturing = shortcutCapturing;
    const label = capturing ? shortcutRecorderLabel() : shortcutLabel();
    const hint = capturing ? t("shortcutEnterHint") : t("shortcutClickHint");
    const bg = capturing ? "#24262d" : "#1e1e1e";
    const border = capturing ? "#6b8afd" : "#3a3a41";
    const fg = capturing ? "#ffffff" : "#f0f0f0";
    const hintColor = capturing ? "#9fb2ff" : "#8b8b93";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="40" viewBox="0 0 420 40"><rect x="1" y="1" width="418" height="38" rx="9" fill="${bg}" stroke="${border}" stroke-width="1.5"/><text x="14" y="25" fill="${fg}" font-family="sans-serif" font-size="13" font-weight="600">${escapeSvgText(label)}</text><text x="406" y="25" text-anchor="end" fill="${hintColor}" font-family="sans-serif" font-size="11">${escapeSvgText(hint)}</text></svg>`;
    let imageId = null;
    try {
      imageId = Images.FromSvg(svg);
    } catch {
      imageId = null;
    }
    return { imageId, svg };
  }

  function handleShortcutKeyDown(event) {
    if (!event || typeof event !== "object") return;
    const key = String(event.key || "");
    const low = key.toLowerCase();
    if (!shortcutCapturing) return;
    if (MODIFIER_KEY_NAMES.has(low) || low === "shift" || low === "control" || low === "alt" || low === "meta") {
      shortcutModPreview = shortcutModsPreviewFromEvent(event);
      refresh();
      return;
    }
    if (low === "escape" && !event.ctrl && !event.alt && !event.meta && !event.shift) {
      shortcutCapturing = false;
      shortcutDraft = "";
      shortcutModPreview = "";
      refresh();
      return;
    }
    if (low === "enter" || low === "return") {
      const normalized = normalizeShortcut(shortcutDraft);
      if (shortcutDraft && !normalized) {
        showError(t("shortcutInvalid"));
        refresh();
        return;
      }
      shortcutCapturing = false;
      shortcutModPreview = "";
      if (normalized) {
        const changedShortcut = normalized !== settings.shortcut;
        shortcutDraft = "";
        if (changedShortcut) saveSettings({ shortcut: normalized });
        else refresh();
        showToast(t("voice"), t("shortcutSaved", { key: formatShortcutLabel(normalized, platform) }), "success", 3);
      } else {
        shortcutDraft = "";
        refresh();
      }
      return;
    }
    const token = shortcutKeyToken(key);
    if (!token) return;
    const mods = shortcutModsFromEvent(event);
    if (!mods.length) {
      shortcutDraft = token;
      shortcutModPreview = "";
      refresh();
      return;
    }
    shortcutDraft = mods.concat(token).join("+");
    shortcutModPreview = "";
    refresh();
  }

  function handleShortcutKeyUp(event) {
    if (!shortcutCapturing || !event || typeof event !== "object") return;
    const low = String(event.key || "").toLowerCase();
    if (MODIFIER_KEY_NAMES.has(low)) {
      const preview = shortcutModsPreviewFromEvent(event);
      if (preview !== shortcutModPreview) {
        shortcutModPreview = preview;
        refresh();
      }
    }
  }

  function beginShortcutCapture() {
    shortcutCapturing = true;
    shortcutDraft = "";
    shortcutModPreview = "";
    refresh();
  }

  function registerToggleCommand() {
    try {
      if (toggleCommandContribution && typeof toggleCommandContribution.Withdraw === "function") {
        toggleCommandContribution.Withdraw();
      }
    } catch {
      // ignore
    }
    toggleCommandContribution = null;
    try {
      toggleCommandContribution = ctx.AddCommand({
        id: "toggle",
        title: t("commandToggle"),
        description: t("commandToggleDescription"),
        keywords: "voice speech microphone dictation tinyasr transcribe whisper record english russian",
        group: t("voice"),
        section: "prompt",
        bind: settings.shortcut || DEFAULT_SHORTCUT,
        editable: true,
        run: () => {
          toggleRecordingSafe();
        },
      });
    } catch {
      toggleCommandContribution = null;
    }
  }

  function setLanguage(code) {
    if (code !== "auto" && !settings.enabled.includes(code)) return;
    if (code === "auto" && settings.enabled.length < 2) return;
    if (settings.active === code) return;
    saveSettings({ active: code, enabled: settings.enabled.slice() });
  }

  function addLanguage(code) {
    const lang = languageByCode(code);
    if (!lang || settings.enabled.includes(code)) return;
    const enabled = LANGUAGES.map((l) => l.code).filter((c) => c === code || settings.enabled.includes(c));
    saveSettings({ active: settings.active, enabled });
    try {
      languageSearch.SetText("");
    } catch {
      // ignore
    }
  }

  function removeLanguage(code) {
    if (!settings.enabled.includes(code)) return;
    if (settings.enabled.length <= 1) {
      showToast(t("voice"), t("atLeastOneLanguage"), "default", 4);
      refresh();
      return;
    }
    const enabled = settings.enabled.filter((c) => c !== code);
    let active = settings.active;
    if (enabled.length < 2) active = enabled[0];
    else if (active !== "auto" && !enabled.includes(active)) active = "auto";
    saveSettings({ active, enabled });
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
      rawLevel = 0;
      releaseLevel();
      try {
        if (handle.Level && typeof handle.Level.Connect === "function") {
          levelUnsub = handle.Level.Connect((value) => {
            const v = Number(value);
            if (Number.isFinite(v)) {
              const c = clamp01(v);
              rawLevel = c;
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
    transcribeToken += 1;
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
    levelValue = 0;
    rawLevel = 0;
    levelPeak = 0;
    uiState = { mode: "idle" };
    refresh();
  }

  function languageEntries(codes) {
    return (codes || [])
      .map((code) => languageByCode(code))
      .filter(Boolean)
      .map((l) => ({ code: l.code, pack: l.pack }));
  }

  function updateDownloadProgress(event) {
    if (!event || typeof event !== "object") return;
    const index = Number(event.index) || downloadState.index || 1;
    const totalPacks = Number(event.total_packs) || downloadState.totalPacks || 1;
    const percent = clamp01((Number(event.percent) || 0) / 100) * 100;
    const overall = totalPacks > 0 ? (((index - 1) + percent / 100) / totalPacks) * 100 : percent;
    downloadState = Object.assign({}, downloadState, {
      running: true,
      index,
      totalPacks,
      pack: String(event.pack || downloadState.pack || ""),
      percent,
      bytes: Number(event.bytes) || 0,
      total: Number(event.total) || 0,
      overall: Math.max(0, Math.min(100, overall)),
    });
    const now = Date.now();
    if (now - lastProgressRefresh > 70) {
      lastProgressRefresh = now;
      refresh();
    }
  }

  async function runDownload(packs, opts) {
    const list = Array.from(new Set((packs || []).filter((p) => PACKS[p])));
    if (!list.length) return;
    const installed = new Set(engine.status.installedPacks || []);
    const missing = list.filter((p) => !installed.has(p));
    if (!missing.length) {
      if (!opts || !opts.silent) showToast(t("voice"), t("allDownloaded"), "default", 3);
      return;
    }
    downloadState = {
      running: true,
      packs: missing,
      index: 0,
      totalPacks: missing.length,
      pack: missing[0],
      percent: 0,
      bytes: 0,
      total: PACKS[missing[0]] ? PACKS[missing[0]].size : 0,
      overall: 0,
      error: "",
    };
    refresh();
    try {
      await engine.downloadPacks(missing, updateDownloadProgress);
      downloadState = Object.assign({}, downloadState, { running: false, overall: 100, percent: 100 });
      refresh();
      if (!opts || !opts.silent) showToast(t("voice"), t("downloadDone"), "success", 3);
    } catch (error) {
      downloadState = Object.assign({}, downloadState, { running: false, error: errorText(error) });
      refresh();
      if (!opts || !opts.silent) showError(t("downloadFailed", { error: errorText(error) }));
      throw error;
    }
  }

  async function ensureModelsFor(language) {
    const codes = language === "auto" ? settings.enabled.slice() : [language];
    const packs = packsForLanguages(codes);
    const installed = new Set(engine.status.installedPacks || []);
    const missing = packs.filter((p) => !installed.has(p));
    if (missing.length) {
      try {
        await runDownload(missing, { silent: true });
      } catch {
        // fall through: helper may still have a cached model or produce a clear error
      }
    }
  }

  function placeTranscript(text, action) {
    const cleaned = String(text || "").trim();
    if (!cleaned) return;
    let current = "";
    try {
      current = String(Composer.Text() || "");
    } catch {
      current = "";
    }
    let next;
    if (!current.trim()) next = cleaned;
    else next = current.replace(/\s+$/, "") + " " + cleaned;
    try {
      Composer.SetText(next);
    } catch {
      Composer.InsertText(cleaned);
    }
    try {
      Composer.Focus();
    } catch {
      // ignore
    }
    if (action === "send") {
      try {
        Commands.Run("prompt.submit");
      } catch (error) {
        showError(t("sendFailed", { error: errorText(error) }));
      }
    }
  }

  async function stopAndTranscribe(action) {
    const sendMode = action === "send";
    const token = ++transcribeToken;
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
      if (token !== transcribeToken) return;
      stopAnimation();
      uiState = { mode: "idle" };
      refresh();
      showError(t("micError", { error: errorText(error) }));
      return;
    }
    if (token !== transcribeToken) return;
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
      if (token !== transcribeToken) return;
      const language = settings.active;
      await ensureModelsFor(language === "auto" ? "auto" : language);
      if (token !== transcribeToken) return;
      const audioB64 = encodeBase64(wav);
      const result = await engine.transcribeBase64(audioB64, language, languageEntries(settings.enabled));
      if (token !== transcribeToken) return;
      const text = String((result && result.text) || "").trim();
      if (!text) {
        showToast(t("voice"), t("noSpeech"), "default", 3);
      } else {
        placeTranscript(text, sendMode ? "send" : "insert");
      }
    } catch (error) {
      if (token !== transcribeToken) return;
      showError(t("transcribeError", { error: errorText(error) }));
    } finally {
      if (token === transcribeToken) {
        stopAnimation();
        recordingMode = "toggle";
        uiState = { mode: "idle" };
        refresh();
      }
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
    if (shortcutCapturing) return;
    toggleRecording().catch((error) => showError(errorText(error)));
  }

  // Mic button press logic: a short click toggles recording; holding starts recording
  // while the pointer is down and stops on release (push-to-talk).
  function handleMicPointerDown() {
    if (uiState.mode === "transcribing") return;
    if (holdCtx) return;
    const mode = settings.interactionMode || "both";
    if (mode === "toggle") {
      holdCtx = { timer: null, holdStarted: false, stopOnUp: false, toggleOnUp: true, holdImmediate: false };
      return;
    }
    if (mode === "hold") {
      const entry = { timer: null, holdStarted: true, stopOnUp: false, toggleOnUp: false, holdImmediate: true };
      holdCtx = entry;
      if (capture) return;
      startRecording("hold")
        .then(() => {
          if (holdCtx !== entry && capture) {
            stopAndTranscribe("insert").catch((error) => showError(errorText(error)));
          }
        })
        .catch((error) => showError(errorText(error)));
      return;
    }
    if (capture) {
      holdCtx = { timer: null, holdStarted: false, stopOnUp: true, toggleOnUp: false, holdImmediate: false };
      return;
    }
    const entry = { timer: null, holdStarted: false, stopOnUp: false, toggleOnUp: false, holdImmediate: false };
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
    if (entry.holdImmediate) {
      if (capture) stopAndTranscribe("insert").catch((error) => showError(errorText(error)));
      return;
    }
    if (entry.toggleOnUp) {
      if (capture) stopAndTranscribe("insert").catch((error) => showError(errorText(error)));
      else startRecording("toggle").catch((error) => showError(errorText(error)));
      return;
    }
    if (entry.holdStarted || entry.stopOnUp) {
      if (capture) stopAndTranscribe("insert").catch((error) => showError(errorText(error)));
      return;
    }
    startRecording("toggle").catch((error) => showError(errorText(error)));
  }

  // ----- UI builders ---------------------------------------------------------

  function stageDetailText() {
    const st = engine.status;
    if (st.stage === "ready") {
      return t("engineDetail", { model: st.model === "multi" ? t("multiPackModel") : st.model || MODEL_ID, python: st.pythonVersion || "3.12" });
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

  function circleIconSrc(kind) {
    const bg = kind === "send" ? "#f2f2f2" : "#323236";
    const fg = kind === "send" ? "#141414" : "#f2f2f2";
    const ring = kind === "send" ? "#f2f2f2" : "#484850";
    let icon = "";
    if (kind === "cancel") {
      icon = `<path d="M8.2 8.2 15.8 15.8 M15.8 8.2 8.2 15.8" fill="none" stroke="${fg}" stroke-width="1.9" stroke-linecap="round"/>`;
    } else if (kind === "stop") {
      icon = `<rect x="9.3" y="9.3" width="5.4" height="5.4" rx="1.1" fill="${fg}"/>`;
    } else {
      icon = `<path d="M12 17.6V6.8 M7.2 11.4 12 6.6l4.8 4.8" fill="none" stroke="${fg}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11.2" fill="${bg}" stroke="${ring}" stroke-width="0.8"/>${icon}</svg>`;
    let imageId = null;
    try {
      imageId = Images.FromSvg(svg);
    } catch {
      imageId = null;
    }
    return { imageId: imageId || undefined, svg };
  }

  function circleButton(view, key, kind, help, onPress, disabled) {
    const art = circleIconSrc(kind);
    return ui.surface({
      key,
      image: art.imageId,
      w: 36,
      h: 36,
      radius: 18,
      opacity: disabled ? 0.4 : 1,
      label: help,
      help,
      onPointerUp: view.Handler(() => {
        if (disabled) return;
        try {
          onPress();
        } catch (error) {
          showError(errorText(error));
        }
      }),
    });
  }

  function renderRecordingBar(view) {
    const transcribing = currentMode() === "transcribing";
    const waveNode = transcribing
      ? ui.text(`${t("transcribingProgress")}${".".repeat(1 + (Math.floor(animTick / 6) % 3))}`, {
          key: "voice-transcribing-text",
          size: 15,
          weight: "medium",
          color: "text-strong",
          noWrap: true,
        })
      : supportsModernSlots
        ? ui.canvas({
            key: "voice-wave-canvas",
            w: 340,
            h: 44,
            viewBox: [340, 44],
            shapes: buildBraidedWave(Date.now() / 1000, levelValue, false),
          })
        : ui.text(waveformText(animTick, levelValue, "recording", 26), {
            key: "voice-wave-fallback",
            size: 18,
            lineHeight: 18,
            mono: true,
            color: "text-strong",
            noWrap: true,
          });
    return ui.row(
      { key: "voice-mobile-bar", w: "full", h: 56, align: "center", gap: 10, px: 10, py: 0, fill: "#1e1e1e", border: "#303036", borderWidth: 1, radius: 9999 },
      [
        circleButton(view, "voice-cancel-btn", "cancel", t("cancelRecording"), () => cancelRecording(), transcribing),
        ui.box({ key: "voice-wave-wrap", grow: 1, minW: 0, align: "center", justify: "center" }, [waveNode]),
        circleButton(
          view,
          "voice-stop-btn",
          "stop",
          t("stopRecording"),
          () => {
            stopAndTranscribe("insert").catch((error) => showError(errorText(error)));
          },
          transcribing,
        ),
        circleButton(
          view,
          "voice-send-btn",
          "send",
          t("sendTranscript"),
          () => {
            stopAndTranscribe("send").catch((error) => showError(errorText(error)));
          },
          transcribing,
        ),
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
      const stateKey = recording ? "rec" : transcribing ? "transcribing" : "idle";
      const children = [micSurface(view, `voice-header-mic-${sid}-${stateKey}`, 24, recording)];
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
      return micSurface(view, `voice-toolbar-mic-${recording ? "rec" : "idle"}`, 26, recording);
    });
  }

  function renderSettings(view) {
    return view.Memo("voice-settings", `v${version}:${languageSearch.Version()}`, () => {
      const st = engine.status;
      const enabledList = enabledLanguages();
      const installedSet = new Set(st.installedPacks || []);
      const options = [
        ...(enabledList.length > 1 ? [{ value: "auto", label: t("autoLanguage") }] : []),
        ...enabledList.map((l) => ({ value: l.code, label: l.label })),
      ];
      const statusLabel =
        st.stage === "ready"
          ? t("engineReady")
          : st.stage === "error"
            ? t("engineError")
            : t("enginePreparing");
      const statusColor =
        st.stage === "ready" ? "status-success" : st.stage === "error" ? "status-danger" : "text-strong";

      const query = String(languageSearch.Text() || "").trim().toLowerCase();
      const already = new Set(settings.enabled);
      let matches = [];
      if (query) {
        const scored = LANGUAGES.filter((l) => !already.has(l.code))
          .map((l) => {
            const label = l.label.toLowerCase();
            const code = l.code.toLowerCase();
            const pack = l.pack.toLowerCase();
            let rank = -1;
            if (label === query || code === query) rank = 0;
            else if (label.startsWith(query) || code.startsWith(query)) rank = 1;
            else if (label.includes(query) || code.includes(query)) rank = 2;
            else if (pack.includes(query)) rank = 3;
            return { l, rank };
          })
          .filter((x) => x.rank >= 0)
          .sort((a, b) => a.rank - b.rank || a.l.label.localeCompare(b.l.label));
        matches = scored.slice(0, 12).map((x) => x.l);
      }

      const selectedPacks = packsForLanguages(settings.enabled);
      const missingPacks = selectedPacks.filter((pack) => !installedSet.has(pack));
      const missingBytes = missingPacks.reduce((sum, pack) => sum + (PACKS[pack] ? PACKS[pack].size : 0), 0);
      const selectedBytes = selectedPacks.reduce((sum, pack) => sum + (PACKS[pack] ? PACKS[pack].size : 0), 0);

      const children = [
        ui.col({ key: "voice-settings-active", gap: 8 }, [
          ui.text(t("activeLanguage"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(t("activeLanguageDescription"), { size: 12, color: "text-weak", wrap: true }),
          ui.select({
            key: "voice-settings-active-select",
            w: 300,
            value: settings.active,
            options,
            onChange: view.Handler((event) => setLanguage(event && event.value)),
          }),
        ]),
        ui.divider({ key: "voice-settings-div-1" }),
        ui.col({ key: "voice-settings-languages", gap: 10 }, [
          ui.text(t("languages"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(t("languagesDescription"), { size: 12, color: "text-weak", wrap: true }),
          ui.row({ key: "voice-settings-chips", gap: 6, wrap: true, align: "center" }, enabledList.map((language) => {
            const pack = PACKS[language.pack];
            const installed = installedSet.has(language.pack);
            return ui.button({
              key: `voice-chip-${language.code}`,
              text: `${language.label}  ×`,
              size: "small",
              variant: "outline",
              help: `${language.code} · ${language.pack} · ${pack ? formatBytes(pack.size) : ""}${installed ? " · " + t("downloaded") : ""} · click to remove`,
              onPress: view.Handler(() => removeLanguage(language.code)),
            });
          })),
          ui.field({
            key: "voice-settings-search",
            editor: languageSearch,
            placeholder: t("searchLanguages"),
            icon: "search",
            clearable: query.length > 0,
          }),
          ...(query
            ? matches.length
              ? matches.map((language) => {
                  const pack = PACKS[language.pack];
                  const installed = installedSet.has(language.pack);
                  return ui.row(
                    {
                      key: `voice-match-${language.code}`,
                      w: "full",
                      align: "center",
                      justify: "between",
                      gap: 8,
                      px: 8,
                      py: 6,
                      radius: 6,
                      hover: "surface-hover",
                      cursor: "pointer",
                      onPress: view.Handler(() => addLanguage(language.code)),
                    },
                    [
                      ui.row({ gap: 8, align: "center", grow: 1, minW: 0 }, [
                        ui.text(language.label, { size: 13, weight: "medium", color: "text-strong", noWrap: true }),
                        ui.text(language.code, { size: 11, mono: true, color: "text-weak" }),
                      ]),
                      ui.row({ gap: 8, align: "center" }, [
                        ui.text(
                          `${language.pack} · ${pack ? formatBytes(pack.size) : ""}${installed ? " · " + t("downloaded") : ""}`,
                          { size: 11, color: installed ? "status-success" : "text-weak", noWrap: true },
                        ),
                        ui.text("+", { size: 15, weight: "semibold", color: "text-strong" }),
                      ]),
                    ],
                  );
                })
              : [ui.text(t("noLanguageMatches"), { key: "voice-settings-no-match", size: 12, color: "text-weak" })]
            : [ui.text(t("searchLanguagesHint", { count: LANGUAGES.length }), { key: "voice-settings-search-hint", size: 11, color: "text-weaker", wrap: true })]),
        ]),
        ui.divider({ key: "voice-settings-div-shortcut" }),
        ui.col({ key: "voice-settings-shortcut-section", gap: 10 }, [
          ui.text(t("shortcutSection"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(t("shortcutDescription", { current: shortcutLabel() }), { size: 12, color: "text-weak", wrap: true }),
          ui.col({ key: "voice-settings-shortcut-row", gap: 6 }, [
            (() => {
              const art = shortcutRecorderSvg();
              return ui.surface({
                key: "voice-shortcut-recorder",
                image: art.imageId || undefined,
                w: 420,
                h: 40,
                radius: 9,
                focusable: true,
                captureKeys: true,
                label: t("shortcutRecorderLabel"),
                help: t("shortcutRecorderHelp"),
                onPointerDown: view.Handler(() => beginShortcutCapture()),
                onKeyDown: view.Handler((event) => handleShortcutKeyDown(event)),
                onKeyUp: view.Handler((event) => handleShortcutKeyUp(event)),
              });
            })(),
            ...(shortcutCapturing
              ? [
                  ui.text(t("shortcutCaptureHelp"), {
                    key: "voice-settings-shortcut-help",
                    size: 12,
                    color: "text-weak",
                    wrap: true,
                  }),
                ]
              : []),
          ]),
          ui.text(t("interactionMode"), { size: 13, weight: "medium", color: "text-strong", mt: 4 }),
          ui.select({
            key: "voice-settings-interaction-mode",
            w: 320,
            value: settings.interactionMode,
            options: [
              { value: "both", label: t("modeBoth") },
              { value: "toggle", label: t("modeToggle") },
              { value: "hold", label: t("modeHold") },
            ],
            onChange: view.Handler((event) => saveSettings({ interactionMode: event && event.value })),
          }),
        ]),
        ui.divider({ key: "voice-settings-div-download" }),
        ui.col({ key: "voice-settings-download", gap: 8 }, [
          ui.text(t("downloadModels"), { size: 14, weight: "semibold", color: "text-strong" }),
          ui.text(
            missingPacks.length
              ? t("downloadSummary", {
                  packsLabel: packCountText(missingPacks.length, preferred),
                  size: formatBytes(missingBytes),
                  packs: missingPacks.join(", "),
                })
              : t("downloadAllReady", {
                  size: formatBytes(selectedBytes),
                  packsLabel: packCountText(selectedPacks.length, preferred),
                }),
            { size: 12, color: "text-weak", wrap: true },
          ),
          ...(missingPacks.length
            ? [
                ui.text(t("downloadWarning", { packs: missingPacks.join(", ") }), {
                  key: "voice-settings-download-warning",
                  size: 11,
                  color: "status-warning",
                  wrap: true,
                }),
              ]
            : []),
          ...(downloadState.running
            ? [
                ui.progressBar({
                  key: "voice-settings-progress",
                  value: Math.round(downloadState.overall || 0),
                  max: 100,
                  tone: "accent",
                  height: 6,
                  label: t("downloadProgressLabel"),
                }),
                ui.text(
                  `${downloadState.pack || ""} · ${Math.round(downloadState.percent || 0)}% · ${formatBytes(downloadState.bytes || 0)} / ${formatBytes(downloadState.total || 0)} · ${downloadState.index || 0}/${downloadState.totalPacks || 0}`,
                  { key: "voice-settings-progress-text", size: 11, mono: true, color: "text-weak" },
                ),
              ]
            : []),
          ...(downloadState.error && !downloadState.running
            ? [ui.text(downloadState.error, { key: "voice-settings-download-error", size: 11, color: "status-danger", wrap: true, selectable: true })]
            : []),
          ui.row({ key: "voice-settings-download-actions", gap: 8, align: "center" }, [
            ui.button({
              key: "voice-settings-download-btn",
              text:
                downloadState.running
                  ? t("downloadingModels")
                  : missingPacks.length
                    ? t("downloadAll", { size: formatBytes(missingBytes) })
                    : t("downloadAllDone"),
              size: "small",
              variant: missingPacks.length && !downloadState.running ? "primary" : "outline",
              disabled: downloadState.running || !missingPacks.length,
              onPress: view.Handler(() => {
                runDownload(missingPacks, { silent: false }).catch(() => {});
              }),
            }),
            ui.text(
              t("installedPacks", {
                installed: selectedPacks.filter((p) => installedSet.has(p)).length,
                total: selectedPacks.length,
                packsLabel: packCountText(selectedPacks.length, preferred),
              }),
              { key: "voice-settings-installed-count", size: 11, color: "text-weak" },
            ),
          ]),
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
        { key: "voice-settings-root", w: "full", maxW: 760, gap: 16, pb: 24, scrollY: true },
        children,
      );
    });
  }

  // ----- contributions -------------------------------------------------------

  if (supportsModernSlots) {
    toolbarSlotEnabled = true;
    registerToolbarSlot();
    toolbarSig = `${currentMode()}|${settings.active}|${settings.shortcut}|${engine.status.stage}`;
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

  registerToggleCommand();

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

  // Keep localized chrome in sync with the app language and language search input.
  I18n.Changed.Connect(() => refresh());
  languageSearch.Changed.Connect(() => refresh());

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
