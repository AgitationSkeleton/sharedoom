// The screen's way round for touch splitscreen (Orientation: Auto, Portrait, Landscape). Portrait:
// the phone upright, a player at either end; Landscape: on its side. Asked of the device where it
// can be: the Android app (its ShareOrientation plugin, mobile/android: the app is otherwise held
// landscape), or a browser that allows screen.orientation.lock (fullscreen, an installed app). Where
// it cannot, the seats are still laid out for the chosen way (seatviews / the engine's split).
//
//   holdOrientation('portrait' | 'landscape' | 'auto')   // a touch splitscreen game starts
//   holdOrientation(null)                                // over: the app's own way again

let held = false;

export function holdOrientation(mode) {
  const app = window.Capacitor?.Plugins?.ShareOrientation;
  if (app) {
    // (auto: the device's sensor, either way; null: back to landscape, the app's own)
    app.set({ mode: mode || 'app' }).catch(() => {});
    return;
  }
  const o = screen.orientation;
  if (!o) return;
  if (mode === 'portrait' || mode === 'landscape') {
    held = true;
    try { o.lock?.(mode)?.catch?.(() => {}); } catch { /* not allowed here */ }
  } else if (held) {
    held = false;
    try { o.unlock?.(); } catch { /* not allowed here */ }
  }
}
