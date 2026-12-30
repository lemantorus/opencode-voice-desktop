# OpenCode Voice Desktop

[![GitHub](https://img.shields.io/github/license/lemantorus/opencode-voice-desktop)](LICENSE)
[![OpenCode Desktop](https://img.shields.io/badge/OpenCode%20Desktop-2.7%2B-blue)](https://opencode.ai)

Local speech-to-text dictation for **OpenCode Desktop**, powered by [TinyASR](https://github.com/dkaraush/tinyasr).

A minimalist microphone icon lives right in the composer toolbar. **Click** it to start recording and click again to stop; **hold** it to talk and release to transcribe. While recording, a compact dark pill appears above the composer with a braided dot-matrix waveform, a **cancel ×**, **stop ■** (inserts into the prompt) and white **send ↑** (transcribes and submits) button. The keyboard shortcut and microphone button behavior are configurable in Settings → Voice Input.

No cloud, no API keys, no audio leaves your machine.

![OpenCode Voice demo — Desktop composer recording with braided waveform, Transcribing…, transcript inserted, Voice Input settings, and TUI /voice recording → transcript](docs/demo.gif)

[Watch the 1280×720 demo video (demo.mp4)](docs/demo.mp4)

![Mic icon in the OpenCode Desktop composer toolbar](docs/screenshots/composer-idle.png)

![Recording pill with braided dot-matrix waveform](docs/screenshots/composer-recording.png)

![Transcribing state — waveform is replaced with Transcribing…](docs/screenshots/composer-transcribing.png)

## Features

- **Minimalist composer mic** — a thin line microphone icon in the composer toolbar instead of a big button or long label.
- **Reliable cancel/send** — cancel increments a request token, calls `AudioCaptureHandle.Cancel()`, clears every state flag and drops any late transcription result, so no toast or text is inserted after cancel. Buttons are 36 px circles with an explicit dark-gray fill so × and ■ stay visible on the bar.
- **Two interaction modes on the same icon**
  - **Click / toggle** — click to start a continuous recording, click again (or press the shortcut) to stop, transcribe and insert.
  - **Hold to talk** — press and hold the mic icon for ~0.25 s, speak while holding, release to stop and transcribe.
- **Braided audio-reactive waveform** — a compact dark pill above the composer (same width as the input, shorter in height) with circular **cancel ×**, **stop ■** (inserts transcript into the prompt) and white **send ↑** (transcribes and submits the message) buttons. When you stop (second shortcut press or ■/↑), the dot-matrix disappears and the center shows **Transcribing…** with animated dots while TinyASR works; the buttons dim until the transcript is inserted and the pill closes. The center is a canvas rendering of 5 braided sine waves (including mirrored pairs) on a dot-matrix grid (4.5 px spacing, 1–1.25 px white round dots) with a spindle envelope and edge fade; it is driven by the host microphone RMS (`AudioCaptureHandle.Level`, full-scale 0–1; calibrated noise floor ≈0.0009 and speech ceiling ≈0.0115 with fast attack 0.38 / release 0.09, holding peaks between 20 Hz level events): silence collapses to a thin dim line with a tiny shimmer, speech expands the waves across most of the canvas height and brightens them.
- **Local TinyASR** — quantized int4 `en-ru-uk` model, CPU only. Uses up to 4 CPU threads by default (override with the `threads` plugin option) to keep the UI responsive, and preloads the default pack at worker startup; measured on a 4-core laptop CPU: ~18–20× realtime for one language on 60 s of English, ~9–10× for dual Auto on sparse English, ~3–4× for dense mixed RU+EN dual-pass. No GPU required.
- **73 languages, 38 TinyASR model packs** — add languages from a searchable picker (type `Russ`, `Span`, `Chin`…), remove them with a click on a chip (`Russian ×`), and see the download size for missing model packs. **Download all** shows the total size, lists packs to be fetched from Hugging Face (TinyASR) and renders a live progress bar. Models are shared by all languages in a pack and stored locally.
- **Auto (detect) with mixed-language speech** — in Auto mode every enabled language is transcribed and native-script words are merged by timestamp, so Russian + English (or other script pairs) can be mixed inside one recording. Pin a single language from Settings or **Voice: Switch language**.
- **Settings → Voice Input** — active language, enable/disable languages, language model download progress, shortcut recorder, microphone button mode, engine status and **Prepare / retry**.
- **Shortcut recorder & button modes** — Settings → Voice Input shows the current keyboard shortcut (default `mod+shift+m` → `Ctrl+Shift+M`); click the field, press your combination (for example `Alt+M` or `Ctrl+Alt+V`) and press **Enter** to save (Esc cancels). The recorder shows modifier previews live and validates the combination. **Microphone button behavior** can be *Hold or click (both)*, *Click to start/stop*, or *Push to talk (hold while speaking)*. The command palette has **Voice: Start / stop dictation**, **Voice: Switch language**, **Voice: Prepare TinyASR**, and **Voice: Settings**.
- **Self-contained runtime** — first run creates an isolated Python 3.12 environment in the plugin's data directory, installs `tinyasr` there and downloads the ~33 MB model. No global `pip install`, no files written to your project.
- **Survives OpenCode updates** — a normal OpenCode Desktop GUI plugin (contract `1.22`) using only documented extension APIs (`composer.toolbar`, `composer.before`, `AddSettingsPage`, `AddCommand`, `Audio`, `Composer`, `Process`). No patching of OpenCode.

| Settings → Voice Input |
| --- |
| ![Voice Input settings page](docs/screenshots/settings.png) |

## Install

### From GitHub

```sh
opencode plugin add github:lemantorus/opencode-voice-desktop
```

> `opencode plugin add` needs OpenCode CLI/Desktop 2.7+ (2.7 recognizes the `./gui-experimental` `plugin.toml` manifest). On older 2.5.x CLIs use the clone/plugins-folder method below.

### Or clone into the plugins folder

```sh
git clone https://github.com/lemantorus/opencode-voice-desktop.git \
  ~/.config/opencode/plugins/opencode-voice-desktop
```

OpenCode Desktop discovers local plugins under `~/.config/opencode/plugins/`. Alternatively list the folder explicitly:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": ["/absolute/path/to/opencode-voice-desktop"]
}
```

Restart or reload OpenCode Desktop, then approve the plugin when prompted (it lists **microphone** and **process** capabilities). You can toggle or reload it in **Settings → Extensions → Plugins**.

### Requirements

- **OpenCode Desktop 2.7.0+** for the inline composer mic icon and recording bar above the composer (tested with 2.7.0 on Linux).
  - On older Desktop 2.6.x the plugin still loads in a reduced legacy mode: no inline composer mic, but `Ctrl+Shift+M` / palette commands work, a mic icon appears in the session header and a language pill appears above the composer.
- A working microphone.
- Network access on first run (downloads `tinyasr` and the `en-ru-uk` model, ~33 MB).
- Either [`uv`](https://docs.astral.sh/uv/) in `PATH` (recommended) or Python 3.12+ with `venv`/`pip`. `uv` is also searched in `~/.local/bin`, `~/.cargo/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.

First-time preparation takes 10–60 seconds; later starts take about a second. Settings → Voice Input shows **Ready · Model en-ru-uk · Python 3.x** when warmed up.

## Use

| Action | How |
|---|---|
| Start / stop recording (toggle) | Click the mic icon in the composer toolbar, or the configurable shortcut (default `Ctrl+Shift+M` / `⌘⇧M`) |
| Hold to talk | Press and hold the mic icon for ~0.25 s, speak, release |
| Cancel recording | Click `×` on the recording bar |
| Stop and transcribe | Click the stop button on the recording bar, release a hold, or toggle |
| Switch active language | Command palette → **Voice: Switch language** (cycles Auto → EN → RU), or Settings → Voice Input |
| Enable / disable languages | Settings → Voice Input → Enabled languages |
| Prepare / retry engine | Settings → Voice Input → **Prepare / retry**, or command **Voice: Prepare TinyASR** |

While recording, the mic icon in the toolbar turns into a small red stop square. The recording bar appears directly above the composer on both the home/new-session screen and inside sessions. The transcribed text is inserted at the cursor and focus returns to the prompt.

### Languages

All 38 TinyASR packs (73 languages: English, Russian, Ukrainian, Spanish, Italian, Portuguese, French, German, Chinese, Japanese, Korean, Arabic, Hindi, Turkish, Vietnamese and many more) are in the language catalog. Default enabled: `English (US)` and `Русский` (pack `en-ru-uk`); add any other language from Settings → Voice Input. Packs are ~29–38 MB each; **Download all** shows the total missing size and downloads only missing packs from Hugging Face (TinyASR) with progress. In **Auto (detect)** each recording is transcribed in every enabled language and native-script words are merged by timestamp (Latin words overlapping Cyrillic/CJK/Arabic/etc. are dropped), so Russian + English or other script pairs can be mixed in one utterance. You can pin a single language at any time from Settings or **Voice: Switch language**.

## Configuration (optional)

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": [
    {
      "package": "opencode-voice-desktop",
      "options": {
        "threads": 4,
        "pythonBinary": "/path/to/python",
        "model": "en-ru-uk"
      }
    }
  ]
}
```

| Option | Default | Meaning |
|---|---|---|
| `threads` | `4` | TinyASR CPU threads (1–16). |
| `pythonBinary` | auto | Explicit Python 3.12+ interpreter that already has `tinyasr` installed. Falls back to the managed environment if it fails. |
| `model` | `en-ru-uk` | TinyASR model pack. The UI language list is built for `en-ru-uk` (`en`, `ru`, `uk`). |

Managed files live in the plugin's OpenCode data directory, e.g.:

```text
~/.local/share/rune-opencode.stable/plugin-data/voice-desktop/venv/
~/.cache/tinyasr/        # model cache
```

## Privacy

- Microphone audio is recorded locally by OpenCode Desktop's `Audio.StartCaptureAsync`, encoded as WAV → base64, sent over stdin to a local Python child process, written to a temporary file there, transcribed and immediately deleted. Nothing is uploaded.
- Network is used only to install `tinyasr` dependencies and download the TinyASR model on first run.
- The plugin writes nothing into your project workspace.

## How it works

- **`plugin.toml`** — GUI plugin manifest: `contract = "1.22"`, capabilities `microphone` and `process`, persistent store `settings`.
- **`init.js`** — window half built from documented OpenCode Desktop APIs:
  - `AddSlot` at `composer.toolbar` — minimalist mic icon (drawn with `Images.FromSvg` on a pointer-capable `ui.surface` so click and hold-release both work),
  - `AddSlot` at `composer.before` — mobile-style recording bar above the composer (only while recording / transcribing),
  - `AddSettingsPage` — Voice Input settings,
  - `AddCommand` — toggle, switch language, prepare engine, open settings,
  - services `Audio`, `Composer`, `Process`, `App`, `Store`, `Toast`, `Layout`, `I18n`, `Images`, `Theme`.
- **`lib/engine.js`** — TinyASR runtime manager: finds or bootstraps Python with `tinyasr`, keeps one worker process alive with the model loaded, sends base64 WAV audio, tracks status.
- **`lib/helper.js`** — embedded Python worker: loads only the TinyASR model packs needed for selected languages (LRU cache), downloads missing packs from Hugging Face with verified gzip and progress events, transcribes each language, and in `auto` mode merges native-script words by timestamp (generic script detection for Cyrillic, Latin, CJK, Hangul, Arabic, Devanagari, Thai, etc.).
- **`lib/languages.js`** — 73-language catalog mapped to the 38 TinyASR model packs with compressed pack sizes.
- **`locales/`** — English and Russian interface strings.
- **`icons/`** — SVG icons (mic, stop, cancel, fallback line/stop icons).
- Canvas circle buttons are drawn with `Images.FromSvg` on pointer surfaces so cancel/stop/send are true round buttons.

Tested on Linux with OpenCode Desktop `2.7.0` (Rune runtime), including real end-to-end hold-to-talk and click-to-toggle recording. Legacy fallback for Desktop `2.6.x` is implemented but lacks the inline composer slot.

## Development

No build step. Syntax check and run locally:

```sh
node --check init.js lib/engine.js lib/helper.js
opencode-desktop --plugin-dir "$PWD" --plugin-index
opencode-desktop --plugin-dir "$PWD"
```

`opencode-desktop` stands for the OpenCode Desktop binary (`~/.local/opt/opencode-desktop/usr/bin/opencode` on Linux installs).

## Troubleshooting

| Symptom | Fix |
|---|---|
| No mic icon in the composer toolbar | Update OpenCode Desktop to `2.7.0+`; on `2.6.x` the plugin runs in legacy fallback mode. Check **Settings → Extensions → Plugins** is enabled. |
| `Could not prepare TinyASR…` | Install `uv` (`curl -LsSf https://astral.sh/uv/install.sh \| sh`) or Python 3.12+, then press **Prepare / retry** in Settings → Voice Input. |
| `Microphone is unavailable` | Check the system input device and microphone permissions for OpenCode Desktop. |
| Holding does not record | Hold the mic icon for at least ~0.25 s; a quick tap toggles instead. |
| First transcription is slow | First run downloads/loads the model; later clips are much faster (~30× realtime on CPU). |
| Language missing | Enable it in **Settings → Voice Input → Enabled languages**, then use **Voice: Switch language**. |

## Credits & license

- Plugin: MIT (see [`LICENSE`](LICENSE)).
- [TinyASR](https://github.com/dkaraush/tinyasr) by dkaraush / Telegram Messenger — Apache-2.0.
- `tinyasr` Python bindings by yshalsager — GPL-3.0-or-later (installed separately at runtime, not bundled).
- [OpenCode](https://opencode.ai) plugin API.
