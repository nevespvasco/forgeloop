# Releasing

Releases are cut by pushing a tag `vX.Y.Z`; `.github/workflows/release.yml` builds Linux (AppImage, deb) on
Ubuntu and macOS (dmg, zip for arm64 and x64) on a macOS runner and attaches them to a GitHub release.

```bash
npm version minor          # updates package.json and tags
git push --follow-tags
```

## Linux

`package.json` sets `desktopName` and `electron-builder.yml` sets `executableName: forgeloop` plus
`StartupWMClass: forgeloop`, so the window groups under the launcher icon in GNOME, KDE and most docks.
The AppImage needs FUSE 2 on some distributions (`sudo apt install libfuse2`), or run it with
`--appimage-extract-and-run`.

## macOS: signing and notarization

Unsigned builds work but Gatekeeper blocks the first launch (right-click → **Open**). To ship a signed,
notarized build, add these repository secrets; `electron-builder` picks them up automatically in CI:

| Secret | Meaning |
|---|---|
| `CSC_LINK` | Base64 or URL of the *Developer ID Application* certificate (`.p12`) |
| `CSC_KEY_PASSWORD` | Password of that `.p12` |
| `APPLE_ID` | Apple ID used for notarization |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for that Apple ID |
| `APPLE_TEAM_ID` | Developer team id |

With `CSC_LINK` absent the workflow keeps producing unsigned artifacts. Hardened runtime is already enabled in
`electron-builder.yml`. The first signed release should be tested on a clean Mac before it is published.

## Auto-update

Not implemented. Users update by downloading the new release. Adding `electron-updater` requires signed macOS
builds, so it is deliberately deferred until signing is in place.
