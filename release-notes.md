### Fixes
- Linux: in a Wayland session the app now starts on XWayland, where mouse look works (1.0.6's native Wayland didn't for players). Set `SHAREDOOM_WAYLAND=1` to keep native Wayland; `--ozone-platform=...` still picks one yourself.
- Credits and other text pages open at the top and scroll with Up/Down, so a gamepad can read them too.
