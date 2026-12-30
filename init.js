// Voice Input (TinyASR) — GUI plugin for OpenCode Desktop.
//
// Adds a Voice button under the new-session composer, a Voice pill and a language pill
// above session composers, a settings page, and palette commands. Recorded audio is
// transcribed locally by TinyASR and inserted into the active prompt using documented
// OpenCode Desktop extension APIs only.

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

function languageInfo(code) {
  return LANGUAGE_BY_CODE.get(code) || LANGUAGES[0];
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

function normalizeSettings(raw, preferred) {
  const stored = raw && typeof raw === "object" ? raw : {};
  const rawEnabled = Array.isArray(stored.enabled) ? stored.enabled : [];
  let enabled = LANGUAGES.map((l) => l.code).filter((code) => rawEnabled.includes(code));
  if (!enabled.length) {
    enabled = LANGUAGES.map((l) => l.code).filter((code) => DEFAULT_ENABLED.includes(code));
  }
  let active = typeof stored.active === "string" ? stored.active : "";
  if (!enabled.includes(active)) {
    active = enabled.includes(preferred) ? preferred : enabled[0];
  }
  return { active, enabled };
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

  const options = ctx.options || {};
  const platform = ["windows", "macos", "linux"].includes(App.Platform) ? App.Platform : "linux";
  const dataDir = typeof App.PluginDataDir === "function" ? App.PluginDataDir() : "";
  const locale = typeof App.Locale === "function" ? String(App.Locale() || "") : "";
  const preferred = locale.toLowerCase().startsWith("ru") ? "ru" : "en";

  const t = (key, args) => I18n.T(key, args);
  const modKey = platform === "macos" ? "⌘⇧M" : "Ctrl+Shift+M";

  /** @type {StoreValue<{ active: string, enabled: string[] }>} */
  const settingsStore = Store.Value("settings", { active: preferred, enabled: DEFAULT_ENABLED.slice() });
  let settings = normalizeSettings(settingsStore.Get(), preferred);
  if (
    settings.active !== (settingsStore.Get() || {}).active ||
    settings.enabled.join(",") !== ((settingsStore.Get() || {}).enabled || []).join(",")
  ) {
    settingsStore.Set(settings);
  }

  const changed = ctx.CreateSignal();
  let version = 0;
  /** @type {any} */ let micPillContribution = null;
  /** @type {any} */ let languagePillContribution = null;
  /** @type {any} */ let draftContribution = null;
  /** @type {any} */ let settingsContribution = null;

  /** @type {AudioCaptureHandle | null} */
  let capture = null;
  /** @type {{ mode: "idle" | "recording" | "transcribing" }} */
  let uiState = { mode: "idle" };

  function refresh() {
    version += 1;
    try {
      changed.Fire();
    } catch {
      // ignore
    }
    for (const contribution of [micPillContribution, languagePillContribution, draftContribution, settingsContribution]) {
      if (contribution && typeof contribution.Refresh === "function") {
        try {
          contribution.Refresh();
        } catch {
          // ignore
        }
      }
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
    settings = normalizeSettings(next, preferred);
    settingsStore.Set(settings);
    refresh();
  }

  function setLanguage(code) {
    if (!settings.enabled.includes(code)) return;
    if (settings.active === code) return;
    saveSettings({ active: code, enabled: settings.enabled.slice() });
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
      const active = enabled.includes(settings.active) ? settings.active : enabled[0];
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

  async function startRecording() {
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
      uiState = { mode: "recording" };
      refresh();
    } catch (error) {
      showError(t("micError", { error: errorText(error) }));
      return;
    }
    if (!engine.isReady() && engine.status.stage !== "error") prepareEngine();
  }

  async function stopAndTranscribe() {
    const handle = capture;
    capture = null;
    if (!handle) {
      uiState = { mode: "idle" };
      refresh();
      return;
    }
    uiState = { mode: "transcribing" };
    refresh();

    let wav = null;
    try {
      wav = await handle.StopAsync();
    } catch (error) {
      uiState = { mode: "idle" };
      refresh();
      showError(t("micError", { error: errorText(error) }));
      return;
    }
    if (!wav || wav.length < 80) {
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
      const result = await engine.transcribeBase64(audioB64, language);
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
    await startRecording();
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
      return { label: t("recordingShort"), icon: "stop", tone: "danger", title };
    }
    if (mode === "transcribing") {
      return { label: t("transcribingShort"), icon: "mic", tone: "accent", title: t("transcribingHint") };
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
        toggleRecording().catch((error) => showError(errorText(error)));
      },
    });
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
      icon: "mic",
      title: `${t("chooseLanguage")} · ${lang.label}`,
      rows,
    };
  }

  function renderDraftButton(view) {
    return view.Memo("voice-draft", `v${version}`, () => {
      const mode = currentMode();
      const lang = languageInfo(settings.active);
      const recording = mode === "recording";
      const transcribing = mode === "transcribing";
      const label = transcribing
        ? t("transcribingShort")
        : recording
          ? t("stopRecording")
          : `${t("voice")} · ${lang.label}`;
      const help = recording
        ? t("stopHint", { key: shortcutLabel() })
        : t("startHint", { language: lang.label, key: shortcutLabel() });
      return ui.row({ key: "voice-draft-row", w: "full", justify: "end", mt: 6 }, [
        ui.button({
          key: "voice-draft-button",
          text: label,
          icon: transcribing ? undefined : recording ? "stop" : "mic",
          size: "small",
          variant: recording ? "danger" : "outline",
          disabled: transcribing,
          help,
          onPress: view.Handler(() => {
            toggleRecording().catch((error) => showError(errorText(error)));
          }),
        }),
      ]);
    });
  }

  function renderSettings(view) {
    return view.Memo("voice-settings", `v${version}`, () => {
      const st = engine.status;
      const enabledSet = new Set(settings.enabled);
      const options = enabledLanguages().map((l) => ({ value: l.code, label: l.label }));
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

  micPillContribution = ctx.AddComposerPill({
    id: "mic",
    order: 20,
    show: () => micPillView(),
    run: () => {
      toggleRecording().catch((error) => showError(errorText(error)));
    },
  });

  languagePillContribution = ctx.AddComposerPill({
    id: "language",
    order: 21,
    show: () => languagePillView(),
  });

  draftContribution = ctx.AddSlot({
    id: "draft",
    at: "new-session.composer.after",
    order: 20,
    render: (view) => renderDraftButton(view),
  });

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
    id: "prepare",
    title: t("commandRetry"),
    keywords: "voice speech tinyasr install prepare runtime model",
    group: t("voice"),
    run: () => retryEngine(),
  });

  // Keep localized chrome in sync with the app language.
  I18n.Changed.Connect(() => refresh());

  ctx.Disposing.Connect(() => {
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
