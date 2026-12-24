// A test page's native layer for local games (docs/LINK.md), in the desktop app's shape
// (src/online/native-link.js takes window.__shareLinkTest first): every call goes to
// tools/verify/linkrelay.mjs, which plays the network between the test pages. The relay's address
// and this page's id come from window.__linkRelay = {url, id}, set by the test before this runs.
(() => {
  const cfg = window.__linkRelay;
  if (!cfg) return;
  const ws = new WebSocket(cfg.url + '?id=' + encodeURIComponent(cfg.id));
  const open = new Promise((res) => ws.addEventListener('open', res, { once: true }));
  const waits = new Map();
  const listeners = [];
  let re = 0;
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => { const b = atob(s); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; };
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.re != null) { waits.get(m.re)?.(m.r); waits.delete(m.re); return; }
    const ev = m.ev.type === 'data' ? { ...m.ev, data: unb64(m.ev.data) } : m.ev;
    for (const f of listeners) f(ev);
  });
  const call = (op) => async (o = {}) => {
    await open;
    const id = ++re;
    return new Promise((res) => { waits.set(id, res); ws.send(JSON.stringify({ op, re: id, ...o, ...(o.data ? { data: b64(o.data) } : {}) })); });
  };
  window.__shareLinkTest = {
    caps: call('caps'), hostStart: call('hostStart'), hostAdvert: call('hostAdvert'), hostStop: call('hostStop'),
    scanStart: call('scanStart'), scanStop: call('scanStop'), connect: call('connect'), send: call('send'), close: call('close'),
    onEvent(f) { listeners.push(f); },
  };
})();
