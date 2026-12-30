# OpenCode Voice Desktop

[![GitHub](https://img.shields.io/github/license/lemantorus/opencode-voice-desktop)](LICENSE)
[![OpenCode Desktop](https://img.shields.io/badge/OpenCode%20Desktop-2.7%2B-blue)](https://opencode.ai)

Local speech-to-text dictation for **OpenCode Desktop**, powered by [TinyASR](https://github.com/dkaraush/tinyasr).

A minimalist microphone icon lives right in the composer toolbar. **Click** it to start recording and click again to stop; **hold** it to talk and release to transcribe. While recording, a mobile-style bar appears above the composer with a live animated dotted waveform, elapsed timer, cancel and stop buttons. The transcribed text is inserted at the cursor in the active prompt.

No cloud, no API keys, no audio leaves your machine.

![Mic icon in the OpenCode Desktop composer toolbar](docs/screenshots/composer-idle.png)

![Mobile-style recording bar with animated waveform](docs/screenshots/composer-recording.png)

## Features

- **Minimalist composer mic** — a thin line microphone icon in the composer toolbar instead of a big button or long label.
- **Two interaction modes on the same icon**
  - **Click / toggle** — click to start a continuous recording, click again (or press the shortcut) to stop, transcribe and insert.
  - **Hold to talk** — press and hold the mic icon for ~0.25 s, speak while holding, release to stop and transcribe.
- **Audio-reactive dotted waveform** — a compact bar above the composer with cancel `×`, elapsed timer, stop button and a 5-row grid of **round colored dots drawn on `ui.canvas`**. The dots are driven by the real microphone level history: while you speak, columns rise and brighten (white centers, violet mid-tones, pink peaks); when it is quiet they gently shimmer. While transcribing the dots flow as a violet-white wave with a spinner. No fake/random wave while live audio is playing.
- **Local TinyASR** — quantized int4 `en-ru-uk` model, CPU only, roughly 30× realtime on a laptop CPU. No GPU required.
- **Auto language detection — mixed Russian + English** — by default (`Auto (detect)`) the plugin transcribes the clip with every enabled language and combines them: Cyrillic words come from the Russian run, Latin words from the English run, merged by word timestamps. A single recording can therefore contain Russian, English or both in one phrase (*«привет как дела hello how are you»*). You can still pin a single language (`English (US)`, `Русский`, `Українська`) in Settings or with **Voice: Switch language**. English and Russian are enabled by default; Ukrainian is off until you enable it.
- **Settings → Voice Input** — active language, enable/disable languages, engine status and **Prepare / retry**.
- **Command palette & shortcut** — `Ctrl+Shift+M` (`⌘⇧M` on macOS), **Voice: Start / stop dictation**, **Voice: Switch language**, **Voice: Prepare TinyASR**, and **Voice: Settings**.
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
| Start / stop recording (toggle) | Click the mic icon in the composer toolbar, or `Ctrl+Shift+M` (`⌘⇧M`) |
| Hold to talk | Press and hold the mic icon for ~0.25 s, speak, release |
| Cancel recording | Click `×` on the recording bar |
| Stop and transcribe | Click the stop button on the recording bar, release a hold, or toggle |
| Switch active language | Command palette → **Voice: Switch language** (cycles Auto → EN → RU), or Settings → Voice Input |
| Enable / disable languages | Settings → Voice Input → Enabled languages |
| Prepare / retry engine | Settings → Voice Input → **Prepare / retry**, or command **Voice: Prepare TinyASR** |

While recording, the mic icon in the toolbar turns into a small red stop square. The recording bar appears directly above the composer on both the home/new-session screen and inside sessions. The transcribed text is inserted at the cursor and focus returns to the prompt.

### Languages

TinyASR's `en-ru-uk` pack covers English, Russian and Ukrainian. Default enabled: `English (US)` and `Русский`; `Українська` is available but disabled by default. With **Auto (detect)** (the default when more than one language is enabled) each recording is transcribed in every enabled language and the native-script words are merged by timestamp, so Russian and English can be mixed freely inside one utterance; a pure Russian or pure English clip returns the clean full result from that language. You can pin a single language at any time from Settings or **Voice: Switch language**. The active language is persisted in plugin storage and existing settings are migrated to Auto.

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
- **`lib/helper.js`** — embedded Python worker source, line-delimited JSON, returns text plus word timestamps. In `auto` mode it runs all enabled languages, scores transcriptions by target script + length, merges native-script words by timestamp (with Cyrillic preferred over overlapping Latin transliteration) and returns `language: "mixed"` plus alternatives when both scripts are present.
- **`locales/`** — English and Russian interface strings.
- **`icons/`** — SVG icons (mic, stop, cancel, fallback line/stop icons).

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
