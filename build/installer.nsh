; 0n3 desktop: electron-builder's NSIS include (package.json build.nsis.include).
;
; 0.12.0: the installer no longer makes a desktop shortcut on its own (build.nsis.createDesktopShortcut: false); the app makes
; one only when the person says yes (keep.mjs, the "shortcut" question). With that flag electron-builder also defines
; DO_NOT_CREATE_DESKTOP_SHORTCUT, and its uninstaller then skips deleting the desktop shortcut (uninstaller.nsh), so an
; uninstall would leave $DESKTOP\0n3.lnk pointing at a removed 0n3.exe: the one the app made after a yes, or the one the
; installers up to 0.11.1 made (an update carries it over).
;
; It is removed here under exactly the rule electron-builder uses for its own shortcuts: on a real uninstall, never when an
; update runs the old uninstaller to keep the shortcuts. $newDesktopLink / $oldDesktopLink are set by setLinkVars earlier in
; the same uninstall section.
!macro customUnInstall
  ${ifNot} ${isKeepShortcuts}
    Delete "$newDesktopLink"
    ${if} "$oldDesktopLink" != "$newDesktopLink"
      Delete "$oldDesktopLink"
    ${endIf}
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ${endIf}
!macroend
