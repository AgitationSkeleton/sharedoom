// The apps' native connections for local games (docs/LINK.md, "The native layer"): the desktop
// app's (window.sharedoomApp.link, client/link.js) or the Android app's (the Capacitor plugin
// ShareLink, LinkPlugin.java), behind one face: every method returns a Promise, data is a
// Uint8Array both ways, and onEvent(f) hears every event. null on the website (no native layer).
// Tests put their own in window.__shareLinkTest (tools/verify/fakelink.js), the Electron shape.

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s) {
  const bin = atob(s || '');
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

function fromCapacitor(p) {
  const call = (name) => (o = {}) => p[name](o).catch((e) => ({ ok: false, error: e?.message || String(e) }));
  return {
    caps: call('caps'),
    hostStart: call('hostStart'),
    hostAdvert: call('hostAdvert'),
    hostStop: call('hostStop'),
    scanStart: call('scanStart'),
    scanStop: call('scanStop'),
    connect: call('connect'),
    send: ({ conn, data }) => p.send({ conn, data: b64(data) }).catch(() => ({ ok: false })),
    close: call('close'),
    onEvent(f) {
      p.addListener('event', (ev) => f(ev.type === 'data' ? { ...ev, data: unb64(ev.data) } : ev));
    },
  };
}

let picked;
export function nativeLink() {
  if (picked !== undefined) return picked;
  const w = typeof window !== 'undefined' ? window : {};
  if (w.__shareLinkTest) return (picked = w.__shareLinkTest);
  if (w.sharedoomApp?.link) return (picked = w.sharedoomApp.link);
  const cap = w.Capacitor;
  if (cap?.isNativePlatform?.() && cap.Plugins?.ShareLink) return (picked = fromCapacitor(cap.Plugins.ShareLink));
  return (picked = null);
}
