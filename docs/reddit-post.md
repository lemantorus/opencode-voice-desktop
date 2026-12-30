# Reddit post draft — r/opencode

**Title:** I built local voice dictation for OpenCode Desktop + TUI with TinyASR — 73 languages, mixed RU/EN speech, no API keys

**GIF (upload `docs/demo.gif` to Reddit or link the raw URL):**
https://github.com/lemantorus/opencode-voice-desktop/blob/master/docs/demo.gif?raw=true

**Body:**

Hey r/opencode! I've been using OpenCode every day and wanted fast, private dictation that works right in the composer without cloud STT or API keys. I ended up making two plugins powered by local [TinyASR](https://github.com/dkaraush/tinyasr):

- **Desktop plugin:** https://github.com/lemantorus/opencode-voice-desktop
- **TUI plugin:** https://github.com/lemantorus/opencode-voice-tui

### What it does

**OpenCode Desktop**
- Mic icon in the composer toolbar: **click** to toggle or **hold** to talk (configurable in Settings).
- Compact dark recording pill above the composer with **cancel ×**, **stop ■** (inserts into the prompt) and white **send ↑** (transcribes and sends immediately).
- Braided dot-matrix audio-reactive waveform driven by real microphone RMS: expands and brightens with voice, collapses to a thin dim line in silence.
- On stop, the dot-matrix is replaced with an animated **Transcribing…** state while TinyASR runs, then the transcript is appended to your prompt preserving existing text (or sent with ↑).
- **73 languages / 38 TinyASR model packs** — searchable language picker (type `Span`, `Russ`, `Chin`…), removable chips, and a **Download all** button showing total missing size with a live progress bar while downloading packs from Hugging Face.
- **Auto mode** transcribes all enabled languages and merges mixed-script speech by timestamp — you can mix Russian and English (or other script pairs) in one sentence.
- **Shortcut recorder** in Settings: click the field, press your key combination (e.g. `Alt+M` or `Ctrl+Alt+V`), press Enter to save. Plus *Hold or click / click toggle / push to talk* modes.
- Everything is local: first run creates an isolated Python env for TinyASR, models are cached locally, no audio leaves your machine.

**OpenCode TUI**
- `/voice` or `Alt+M` (shortcut configurable with `/voice-shortcut`) to start/stop dictation; transcript pastes into the active prompt.
- Same 73-language catalog, `/voice-language`, `/voice-languages` searchable picker, Auto mixed-language speech, live status pill with waveform and timer.
- Missing model packs download automatically on first use.

### Install

Desktop:
```sh
opencode plugin add github:lemantorus/opencode-voice-desktop
```
Then restart OpenCode Desktop and approve the plugin (it asks for microphone + process capabilities).

TUI:
```sh
git clone https://github.com/lemantorus/opencode-voice-tui.git
```
Add the path to `~/.config/opencode/cli.json`:
```json
{
  "plugins": ["/absolute/path/to/opencode-voice-tui"]
}
```

**Links:**
- Desktop plugin + screenshots/GIF: https://github.com/lemantorus/opencode-voice-desktop
- TUI plugin: https://github.com/lemantorus/opencode-voice-tui

Tested on Linux with OpenCode Desktop 2.7.0 and OpenCode TUI 2.5.1. Feedback and language requests welcome!
