# 0n3 for your desktop

A chat bubble that sits on top of every window. Ask in plain words; **your own AI on this computer** (Claude Code, Codex
or Gemini CLI) does the work through the apps you connected at [0n3.app](https://0n3.app), and asks you before
anything it is unsure about. No API key, no credits. 0n3 works with Claude Duet by voice.

**Download:** the latest release — `0n3-mac-arm64.dmg` (Apple silicon), `0n3-mac-x64.dmg` (Intel), `0n3-win-x64.exe`.
Not code-signed yet: on a Mac, right-click the app → Open the first time; on Windows, SmartScreen → More info → Run anyway.

What is inside: an Electron shell around the 0n3 desk agent from the `0nmcp` package.

- **The corner button and the small window.** Press **⌘⇧Space** (Ctrl+Shift+Space) anywhere. The small window is this
  computer's own terminal (Claude, ChatGPT, Gemini or the 0n3 Bot), Sessions, Commands, Jobs & phone (0n3.app/chat) and
  Settings. Sign in once; this computer becomes your desk.
- **The full window.** Press **⌘⇧0** (Ctrl+Shift+0), the ⤢ button, the tray or View → Open the full window. It is laid
  out like 0n3.app: Chat, Sessions, Projects, History, Commands, Settings, and Jobs & phone and Where we left off shown from
  0n3.app inside the window. It can go full screen.
- **Sessions.** Every app and AI that used your account (read from 0n3.app/api/sessions with this computer's own key), the
  project each was on, the last thing it asked and where it was, plus this computer's own terminal.
- **Keep it handy.** The first time, 0n3 asks one question at a time and remembers each answer: on a Mac, move to
  Applications, open at login and show in the Dock (with how to keep it there); on Windows, open at login, a desktop
  shortcut (the installer no longer makes one without asking) and how to pin to the taskbar. Settings → Keep 0n3 handy
  changes any answer. Apps cannot pin themselves to the Dock or the taskbar; only you can.

```
npm install
npm start          # run it here
npm test           # unit tests + the route guard (scripts/check-route-auth.mjs)
npm run dist       # build the installers into dist/
```

Source license: BUSL-1.1 (RocketOpp LLC). The desk agent and its protocol are documented at https://0n3.app/developers.
