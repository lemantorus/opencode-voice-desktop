# OpenCode Voice Desktop

Local speech-to-text dictation for **OpenCode Desktop**, powered by [TinyASR](https://github.com/dkaraush/tinyasr).

Press a button (or `Ctrl+Shift+M`), speak, press again — the transcribed text is inserted straight into the active prompt. No cloud, no API keys, no audio leaves your machine.

- **Local TinyASR** — quantized int4 model, CPU only, ~30× realtime on a laptop CPU.
- **Languages** — English (US), Русский and optionally Українська from the `en-ru-uk` TinyASR model. English and Russian are enabled by default; Ukrainian is off until you turn it on.
- **Language picker** — switch the active language from the `EN ▾` pill above the prompt or from **Settings → Voice Input**.
- **Survives OpenCode updates** — a normal OpenCode Desktop GUI plugin (contract `1.22`) using only documented extension APIs. No patching of OpenCode itself.
- **Self-contained runtime** — on first run the plugin creates an isolated Python 3.12 environment in its own data directory and installs `tinyasr` there. No global `pip install`, no files written to your workspace.

## Install

### From GitHub (after publishing this repository)

```sh
opencode plugin add github:<your-user>/opencode-voice-desktop
```

OpenCode Desktop loads the GUI part from the global plugin list automatically once the plugin package is installed and listed in `~/.config/opencode/opencode.jsonc`.

### Or clone into the plugins folder

```sh
git clone https://github.com/<your-user>/opencode-voice-desktop.git \
  ~/.config/opencode/plugins/opencode-voice-desktop
```

OpenCode Desktop discovers local plugins under `~/.config/opencode/plugins/`. Alternatively add the folder explicitly:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": ["/absolute/path/to/opencode-voice-desktop"]
}
```

Restart OpenCode Desktop (or reload the plugin in **Settings → Extensions → Plugins**). The first time it runs, the app asks you to approve the plugin and lists its capabilities:

- **microphone** — to record your voice;
- **process** — to run the local Python/TinyASR helper and set up its isolated runtime.

### Requirements

- OpenCode Desktop `2.6+` (GUI plugin contract `1.22`).
- A working microphone.
- Network access on the first run (downloads the `tinyasr` package and the ~33 MB `en-ru-uk` model).
- Either [`uv`](https://docs.astral.sh/uv/) in `PATH` (recommended; the plugin uses `uv venv --python 3.12`) or Python 3.12+ with `venv`/`pip`. `uv` is looked up in `PATH`, `~/.local/bin`, `~/.cargo/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.

First-time preparation usually takes 10–60 seconds. Progress is shown in the Voice pill and in **Settings → Voice Input**. Later starts take about a second.

## Use

### On the home / new-session screen

Click the **`Voice · English (US)`** button under the prompt. It turns into a red **`Stop recording`** button. Click it again — the audio is transcribed and inserted at the caret. While transcribing, the button is disabled.

### In a session

- **`Voice · EN`** pill above the prompt — click to start/stop recording.
- **`EN ▾`** pill — opens a menu with enabled languages, start/stop and **Voice settings…**.
- **`Ctrl+Shift+M`** (`⌘⇧M` on macOS), or the command palette command **`Voice: Start / stop dictation`** — toggles dictation without touching the mouse.

After transcription the text is inserted at the cursor in the active composer and focus returns to the prompt.

### Settings → Voice Input

- **Active language** — used for the next recording.
- **Enabled languages** — checkboxes for `English (US)`, `Русский`, `Українська`. Only enabled languages appear in the language picker. At least one must stay enabled.
- **TinyASR engine** — status, model/Python version and a **Prepare / retry** button.

Default enabled languages: `English (US)` and `Русский`. `Українська` is disabled by default.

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
| `pythonBinary` | auto | Explicit Python 3.12+ interpreter that already has `tinyasr` installed. The plugin still falls back to its managed environment if this fails. |
| `model` | `en-ru-uk` | TinyASR model pack. The UI language list is built for `en-ru-uk` (`en`, `ru`, `uk`). |

The plugin stores its settings and managed Python environment in its per-plugin OpenCode data directory (`App.PluginDataDir()`), for example:

```text
~/.local/share/rune-opencode.stable/plugin-data/voice-desktop/
```

## Privacy

- Audio is recorded locally, sent as base64 to a child Python process over stdin, written to a temporary file inside the Python helper, transcribed and immediately deleted. Nothing is uploaded.
- Network is used only to install `tinyasr` dependencies and download the TinyASR model on first run.
- The plugin writes no files into your project workspace.

## How it works

- **`plugin.toml`** — GUI plugin manifest (window half only): `contract = "1.22"`, capabilities `microphone` and `process`, one persistent store `settings`.
- **`init.js`** — contributions built only from documented OpenCode Desktop APIs:
  - `AddComposerPill` (mic pill + language pill),
  - `AddSlot` (`new-session.composer.after` for the home/draft button),
  - `AddSettingsPage` (language and engine settings),
  - `AddCommand` (`voice-desktop.toggle`, `voice-desktop.settings`, `voice-desktop.prepare`),
  - services `Audio`, `Composer`, `Process`, `App`, `Store`, `Toast`, `Layout`, `I18n`.
- **`lib/engine.js`** — TinyASR runtime manager: finds/bootstraps Python with `tinyasr`, keeps one worker alive with the model loaded, queues transcription requests and tracks status.
- **`lib/helper.js`** — embedded Python worker source (spawned with `python -u -c`), speaks line-delimited JSON, returns text plus word timestamps.
- **`locales/`** — English and Russian interface strings.
- **`icons/`** — sanitized SVG mic/stop icons.

Tested on Linux with OpenCode Desktop `2.6.3` (Rune runtime). macOS and Windows code paths are implemented (platform-aware paths/quotes and recorder-free capture via the host `Audio` API), but were not tested in this environment.

## Development

No build step. Syntax check and load locally:

```sh
node --check init.js lib/engine.js lib/helper.js
opencode-desktop --plugin-dir "$PWD" --plugin-index
opencode-desktop --plugin-dir "$PWD"
```

`opencode-desktop` in this repo's docs stands for the OpenCode Desktop binary (`~/.local/opt/opencode-desktop/usr/bin/opencode` on Linux installs). Saving files reloads the plugin when the app runs with `--plugin-hot`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Could not prepare TinyASR…` | Install `uv` (`curl -LsSf https://astral.sh/uv/install.sh \| sh`) or Python 3.12+, then press **Prepare / retry** in Settings → Voice Input. |
| `Microphone is unavailable` | Check the system input device and microphone permissions for OpenCode Desktop. |
| First transcription is slow | First run downloads the model (~33 MB) and loads it (~1 s). Subsequent clips are much faster (~30× realtime on CPU). |
| Language missing from picker | Enable it in **Settings → Voice Input → Enabled languages**. |
| Plugin paused after an OpenCode update | Enable it in **Settings → Extensions → Plugins**. If the contract version changed, bump `contract` in `plugin.toml` to match the host. |

## Credits & license

- Plugin: MIT (see [`LICENSE`](LICENSE)).
- [TinyASR](https://github.com/dkaraush/tinyasr) by dkaraush / Telegram Messenger — Apache-2.0.
- `tinyasr` Python bindings by yshalsager — GPL-3.0-or-later (installed separately at runtime, not bundled).
- [OpenCode](https://opencode.ai) plugin API.
