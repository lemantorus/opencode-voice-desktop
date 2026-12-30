# Reddit / launch post draft

**Title:** 33 MB, 73 languages, 0 API keys: local voice dictation for OpenCode Desktop + TUI

**GIF:** `docs/demo.gif` (Desktop recording → Transcribing… → transcript, Settings → Voice Input, and TUI `/voice` → transcript)
Raw link: https://github.com/lemantorus/opencode-voice-desktop/blob/master/docs/demo.gif?raw=true

**Body:**

**33 MB. 73 languages. 0 API keys.** That's local voice dictation for OpenCode, powered by TinyASR.

I built two plugins so you can talk instead of typing, without sending audio to the cloud:

- **OpenCode Desktop** — mic in the composer toolbar (click-to-toggle or hold-to-talk), a compact pill with a braided audio-reactive waveform, **cancel × / stop ■ / send ↑**, and an animated **Transcribing…** state. Settings include 73 languages, removable language chips, one-click model downloads with progress, a shortcut recorder, and mic button modes.
- **OpenCode TUI** — `/voice` or `Alt+M`, a footer waveform + timer, `/voice-languages` searchable picker, `/voice-shortcut`, 73 languages, and mixed RU/EN speech in Auto mode.

TinyASR runs fully offline on CPU, models are cached locally, and mixed Russian + English speech is merged by timestamps. No API keys. No subscriptions.

**Install**
```sh
# Desktop (OpenCode 2.7+)
opencode plugin add github:lemantorus/opencode-voice-desktop

# TUI
opencode plugin add github:lemantorus/opencode-voice-tui
```

**Links**
- Desktop plugin: https://github.com/lemantorus/opencode-voice-desktop
- TUI plugin: https://github.com/lemantorus/opencode-voice-tui

Tested on Linux with OpenCode Desktop 2.7.0 and OpenCode TUI 2.5.1. If it saves you a tab-switch, a star helps a lot ⭐
