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
node scripts/release-sign.mjs sums <x.y.z>   # dist/0n3-checksums.json: upload it with every release
```

**Updates are checked before they replace the app (0.12.1).** Update now downloads the new build, then checks it against
the release's `0n3-checksums.json` (sha256 and size per file) before anything is swapped. `updater.mjs` has two pins, both
empty today, so current builds keep updating — and the app logs, on every start and every update, that updates are NOT
signed:

- `UPDATE_KEYS` — once a release key is pinned (`node scripts/release-sign.mjs keygen <file>`, keep the file offline), a
  release without a checksums file signed by that key is refused. Sign each release with
  `DESKTOP_RELEASE_SIGNING_KEY_FILE=<file> node scripts/release-sign.mjs sums <x.y.z>`.
- `MAC_TEAM_ID` — once the app is signed with an Apple Developer ID (`build.mac.identity`), set the Team ID and a Mac
  update must pass `codesign --verify --deep --strict` with that TeamIdentifier.

Source license: BUSL-1.1 (RocketOpp LLC). The desk agent and its protocol are documented at https://0n3.app/developers.
