// Options > App: install ShareDoom on this device (the web app, the desktop
// app or the Android app), its version and its update (the notice under the
// main menu is src/shell/updates.js). Installs itself into the shell's
// screens (screens.js links to S.app).

import { offline } from '../offline/offline.js';
import { desktopApp, isAndroidApp, android, openOutside, RELEASES } from '../offline/native.js';
import { updates } from './updates.js';
import { VERSION } from '../version.js';

export function appScreens(app, S) {
  app.screens = S;              // (tests open screens directly)
  const P = (text, extra = {}) => ({ type: 'para', text, ...extra });
  const link = (label, url) => ({ type: 'action', label, run: () => openOutside(url) });

  S.app = () => ({
    title: 'App',
    items: () => {
      const out = [];
      const dt = desktopApp();
      if (dt) {
        out.push(P(`ShareDoom for desktop, version ${dt.version}.`, { center: true, color: 'gold' }));
        const u = updates.current;
        if (u?.kind === 'desktop') {
          out.push(P(`Version ${u.version} is ready. It installs when you quit.`, { center: true }));
          out.push({ type: 'gap' }, { type: 'action', label: 'Restart to update', run: () => { if (app.state === 'title') u.run(); } });
        } else if (u?.kind === 'desktop-notify') {
          out.push(P(`Version ${u.version} is out.`, { center: true }));
          out.push({ type: 'gap' }, { type: 'action', label: `Download version ${u.version}`, run: u.run });
        } else {
          out.push(P('Up to date.', { center: true }));
        }
        out.push({ type: 'gap' }, link('Release notes', RELEASES));
        return out;
      }
      if (isAndroidApp()) {
        out.push(P(`ShareDoom for Android${android.version ? ', version ' + android.version : ''}.`, { center: true, color: 'gold' }));
        if (android.update) {
          out.push(P(`Version ${android.update.version} is out.`, { center: true }));
          out.push({ type: 'gap' }, link(`Download version ${android.update.version}`, android.update.url));
        } else {
          out.push(P('Up to date.', { center: true }), { type: 'gap' }, link('Releases page', RELEASES));
        }
        return out;
      }
      out.push(P(`ShareDoom ${VERSION === 'dev' ? '(development copy)' : 'version ' + VERSION}.`, { center: true, color: 'gold' }));
      if (offline.updateReady) {
        out.push({ type: 'action', label: 'New version ready: reload', run: () => offline.applyUpdate() }, { type: 'gap' });
      }
      if (offline.installed) {
        out.push(P('Installed. Plays offline.', { center: true, color: 'gold' }));
      } else if (offline.prompt) {
        out.push({ type: 'action', label: 'Install on this device', run: async () => { await offline.install(); app.menu.render(); } });
        out.push(P('Plays offline, with its own icon.', { center: true }));
      } else if (offline.ios) {
        out.push(P('To install: Share, then Add to Home Screen.', { center: true }));
      } else {
        out.push(P('Install from the browser menu to play offline.', { center: true }));
      }
      const st = offline.status;
      if (offline.enabled && st) {
        const mb = st.wads[0] === st.wads[1] ? 'Ready to play offline.' : `Saving for offline play: ${st.wads[0]} of ${st.wads[1]}.`;
        out.push(P(mb, { center: true, color: 'gray' }));
      }
      out.push({ type: 'gap' });
      out.push(link('Desktop app: Windows, Mac, Linux', RELEASES));
      out.push(link('Android app (APK)', RELEASES));
      return out;
    },
  });

  // Keep the App screen current.
  const refresh = () => { if (app.menu.screen?.title === 'App') app.menu.render(); };
  offline.listeners.add(refresh);
  updates.listeners.add(refresh);
  androidBack(app);
}

// Android's back gesture: pauses a game, goes back in the menu, and on the
// main menu puts the app in the background (never quits in the middle of play).
function androidBack(app) {
  const App = isAndroidApp() && window.Capacitor.Plugins?.App;
  if (!App?.addListener) return;
  App.addListener('backButton', () => {
    if (app.state === 'game') app.pause();
    else if (app.state === 'paused' && app.menu.stack.length <= 1) app.resume();
    else if (app.menu.stack.length > 1) app.menu.pop();
    else App.minimizeApp?.();
  });
}
