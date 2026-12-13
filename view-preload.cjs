// The 0n3.app pages shown INSIDE the desktop app's full window (0.12.0): Jobs & phone (/chat?embed=1) and Where we left off
// (/left-off?embed=1). They get no way into the app (security review A11): no IPC, no on3desktop, no desk sign-in. Only a flag
// that says they are in the full window, so 0n3.app keeps its links in the window instead of sending them to the browser
// (web/src/App.jsx go(): window.on3window.full === true).
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('on3window', Object.freeze({ full: true }));
