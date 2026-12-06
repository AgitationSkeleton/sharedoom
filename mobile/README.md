# ShareDoom for Android

The website's game as an Android app (Capacitor 8), released as an `.apk` on
GitHub Releases. It carries the published site (`build/site/`: the shell, the
built engine and the WADs), so it plays with no connection, on the whole
screen (immersive: bars hidden, a swipe from the edge shows them), in
landscape either way up, with the screen kept on. Its page is
`https://localhost/`: the online server's `ALLOWED_ORIGINS` must include it.
Android's back gesture pauses a game and goes back in the menus.

An app from outside a store cannot update itself, and it never installs
anything silently: on start and every 6 hours it asks the GitHub API for the
latest release of `AgitationSkeleton/sharedoom` (`REPO` in
`src/offline/native.js`; 404, rate limits and no connection are ignored) and,
when it is newer and has an `.apk` among this repository's release downloads,
the main menu shows "VERSION X IS OUT - CLICK TO DOWNLOAD" (never during a
game; also in Options > App). That opens the `.apk` in the system browser;
Android installs it over the app, keeping settings, only if it is signed with
the same key.

The launcher icons are Doomguy's face, drawn from doom1.wad by
`tools/gen_icons.py --android` when `npm run sync` runs `web.mjs` (any Python 3;
set `PYTHON` if it is not on the PATH) into `android/app/src/sharedoom/res/`,
which is gitignored and layered over `src/main/res` by `app/build.gradle`. The
committed launcher icons are the neutral ones (`tools/make_icons.py`).

The website also installs as an app on Android and iPhones (Options > App);
this app is for those who prefer an `.apk`.

## Building

Needs Node 22+, JDK 21 and the Android SDK (platform 36, build-tools 36), with
`JAVA_HOME` and `ANDROID_HOME` set.

```
powershell -File tools/build_engine.ps1     # dist/engine/
python tools/build_site.py                  # build/site/
cd mobile
npm install
npm run sync                                # build/site -> www/ -> android/ (web.mjs, cap sync)
cd android
.\gradlew.bat assembleDebug                 # app/build/outputs/apk/debug/app-debug.apk
.\gradlew.bat assembleRelease "-PversionCode=1" "-PversionName=0.1.0"   # signed if SHAREDOOM_KEYSTORE is set
```

(In PowerShell, quote Gradle `-P` arguments: unquoted, `-PversionName=0.1.0`
is split at the dot.) `tools/make_icons.py` draws the neutral launcher icons and
splash screens; `tools/gen_icons.py` the face ones (above). Without a local emulator, the
**Android test** workflow (`.github/workflows/android-test.yml`, started by
hand) installs a debug build in one and runs `tools/verify/android.py`.

## Releases and the signing key

The **App** workflow (`.github/workflows/app.yml`) builds the release APK on a
version tag, as `ShareDoom-<version>-android.apk` in the same release; its
version code is the workflow's run number (always higher than the last).

It is signed with the release key, read by gradle from `SHAREDOOM_KEYSTORE`
(the keystore's path), `SHAREDOOM_KEYSTORE_PASSWORD`, `SHAREDOOM_KEY_ALIAS`
and `SHAREDOOM_KEY_PASSWORD`. In the workflow these come from the repository
secrets `SHAREDOOM_KEYSTORE_BASE64` (the keystore, base64),
`SHAREDOOM_KEYSTORE_PASSWORD`, `SHAREDOOM_KEY_ALIAS`, `SHAREDOOM_KEY_PASSWORD`.

The keystore lives outside the repository (`<keys>/`, with its alias and
passwords kept beside it) and must be backed up. **An update signed
with another key will not install over the app**: lose the key and every
player has to uninstall and install afresh.

## No store, no iOS app

Not on Google Play or the App Store for now. iPhones and iPads install the
website from Safari (Share, Add to Home Screen), which plays offline too.
