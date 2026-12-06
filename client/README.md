# ShareDoom for desktop

The website's game as a program of its own (Electron) for Windows, macOS and
Linux. It carries the published site (`build/site/`, made by
`tools/build_site.py`: the shell, the built engine and the WADs) and serves it
as `app://game/`, so it plays with no connection. It updates itself from the
repository's GitHub Releases (below). Options > App shows its version.

- No menu bar, so no browser shortcuts: Ctrl+W, Ctrl+R and the rest are the
  game's keys. F11 toggles full screen (also Options > Video > Fullscreen).
- Links (releases page, credits) open in the system browser.

## Running it from the repository

```
powershell -File tools/build_engine.ps1     # dist/engine/ (once, and after engine changes)
cd client
npm install
npm start                                   # the repository's own files
npm start -- --site=../build/site           # the built site instead
```

If `electron` starts as plain Node, the environment has `ELECTRON_RUN_AS_NODE`
set (editors built on Electron do this): unset it.

Switches: `--site=DIR`, `--no-update`, `--user-data=DIR`, and for tests
`--test-window` (never shown, muted, no update check) or `--test-window=x,y`
(shown at x,y without taking the focus).

## Building

```
python tools/build_site.py                  # build/site/ (needs dist/engine/)
cd client
npx electron-builder --dir --publish never  # dist/win-unpacked/ (quick, for tests)
npm run dist                                # installers for this OS into dist/
```

The configuration is `electron-builder.js` (not package.json). Targets:
Windows NSIS installer + zip, macOS dmg + zip (universal; the zip is what macOS
updates use), Linux AppImage + deb. The app's icon is Doomguy's face from
`build/site/icons/icon-512.png` (drawn from doom1.wad by `tools/gen_icons.py`
when `tools/build_site.py` runs; id's art is never committed); without a built
site it falls back to the neutral `icon.png`.

`npm test` checks the update wiring and the builder configuration in plain
Node (no Electron, no network).

`tools/verify/app.py` starts the built app hidden, checks the game loads and
plays, and kills it afterwards.

## Updates

`updates.js`, wired by `main.js` in packaged builds (not with `--test-window`
or `--no-update`): electron-updater with the GitHub provider, over HTTPS.

- Checked at start and every 4 hours, downloaded in the background. The page
  then shows "VERSION X IS READY - RESTART TO UPDATE" under its main menu (and
  Options > App offers it); it is never shown or acted on during a game.
  Otherwise the update installs when the app is closed.
- Integrity: electron-updater checks each download's SHA-512 against the
  release's `latest.yml` / `latest-mac.yml` / `latest-linux.yml`. On Windows,
  once builds are signed, the installer must also carry the publisher's
  signature (below). Until then, integrity rests on HTTPS and the SHA-512 in the
  release, so on the GitHub account that publishes releases.
- No downgrades, no pre-releases. Offline, no repository yet (404) or
  rate-limited: nothing is shown, it tries again later.
- Copies that cannot replace themselves say "VERSION X IS OUT - CLICK TO
  DOWNLOAD" and open the release page: the Windows zip, an unsigned macOS app
  (Squirrel.Mac needs a Developer ID signature; checked with `codesign` at
  runtime) and the .deb. The NSIS install and the AppImage update themselves.

## Releases

The **App** workflow (`.github/workflows/app.yml`) builds every target and
publishes them as a GitHub release when a version tag is pushed:

```
git tag v0.2.0
git push origin v0.2.0
```

The version comes from the tag. Installed apps update from the latest release
of `AgitationSkeleton/sharedoom`.

## Signing

The builds are not signed yet. Windows shows "Windows protected your PC" the
first time (More info, Run anyway), and macOS needs right-click, Open. Windows
(installer) and Linux (AppImage) update themselves anyway; macOS only
auto-updates a signed app, so unsigned Macs are told when a version is out.

Signing turns itself on when certificates are added to the repository
(`electron-builder.js`, `.github/workflows/app.yml`):

- **Windows:** secrets `WIN_CSC_LINK` (the .pfx, base64 or a URL) and
  `WIN_CSC_KEY_PASSWORD`. electron-builder then signs, fails rather than ship
  unsigned (`forceCodeSigning`), and writes the certificate's subject name as
  `publisherName` into the app's `app-update.yml`: from then on installed apps
  refuse any update not signed by that publisher. The repository variable
  `SHAREDOOM_WIN_PUBLISHER` overrides the name (e.g. for a cloud-HSM
  certificate). Never set a publisher without signing: apps would refuse every
  update. The first signed release is installed as an update by unsigned apps
  (they do not check yet); after that the check is on.
- **macOS:** secrets `CSC_LINK` and `CSC_KEY_PASSWORD` (a Developer ID
  Application certificate); add `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and
  `APPLE_TEAM_ID` to notarize. Signed apps then update themselves.
