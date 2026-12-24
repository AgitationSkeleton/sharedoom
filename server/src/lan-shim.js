// Stand-ins for the Cloudflare Workers runtime, so the room server (room.js) can run in the host's
// page for a local game (lan.js, docs/LINK.md). tools/build_lan.mjs bundles lan.js with these:
// `cloudflare:workers` resolves to this file, and the globals Response and WebSocketPair in the
// server's modules are these (esbuild's inject), never the browser's (whose Response refuses a
// status of 101 and has no webSocket).

/** A Durable Object's base: ctx and env, as the runtime gives them. */
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

/** The reply of a fetch handler: status, headers, a body, and for a WebSocket the client's end. */
export class Response {
  constructor(body = null, init = {}) {
    this.status = init.status ?? 200;
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new Headers(init.headers || {});
    this.webSocket = init.webSocket || null;
    this.body = body;
  }
  async text() { return this.body == null ? '' : String(this.body); }
  async json() { return JSON.parse(await this.text()); }
}

/**
 * The two ends of a WebSocket inside one page, as the runtime's WebSocketPair: what one end sends
 * the other gets as a message (strings as they are, bytes as an ArrayBuffer of its own), always
 * later and in order, never inside the send. close() on either end closes both: each gets one
 * close event, the other end first.
 */
class End {
  constructor() {
    this.peer = null;
    this.readyState = 1;
    this.binaryType = 'arraybuffer';
    this.protocol = '';
    this.listeners = { message: [], close: [], error: [], open: [] };
    this.bufferedAmount = 0;        // (lan.js sets it from the connection behind, for the host's pacing)
  }
  accept() {}
  addEventListener(type, f) {
    (this.listeners[type] ||= []).push(f);
    if (type === 'message') this.flush();
  }
  set onmessage(f) { this._onmessage = f; if (f) this.flush(); }
  get onmessage() { return this._onmessage || null; }
  // (as the runtime's: messages that come before anyone listens wait for the first listener)
  flush() {
    const q = this.backlog;
    if (!q || !q.length) return;
    this.backlog = null;
    for (const ev of q) this.dispatch('message', ev);        // (now, so nothing newer overtakes them)
  }
  removeEventListener(type, f) { const l = this.listeners[type]; if (l) { const i = l.indexOf(f); if (i >= 0) l.splice(i, 1); } }
  dispatch(type, ev) {
    if (type === 'message' && !this.listeners.message.length && !this._onmessage) { (this.backlog ||= []).push(ev); return; }
    for (const f of [...(this.listeners[type] || [])]) {
      try { f(ev); } catch (e) { console.error(e); }
    }
    const on = this['on' + type];
    if (typeof on === 'function') { try { on.call(this, ev); } catch (e) { console.error(e); } }
  }
  send(data) {
    if (this.readyState !== 1) return;
    let d = data;
    if (typeof d !== 'string') {
      const u = d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
      d = u.slice().buffer;
    }
    const peer = this.peer;
    // (a message sent just before a close still arrives: the close comes after it, in order)
    queueMicrotask(() => { if (!peer.gotClose) peer.dispatch('message', { data: d }); });
  }
  close(code = 1000, reason = '') {
    if (this.readyState !== 1) return;
    const a = this.peer, b = this;
    a.readyState = 3;
    b.readyState = 3;
    queueMicrotask(() => {
      a.gotClose = b.gotClose = true;
      a.dispatch('close', { code, reason, wasClean: true });
      b.dispatch('close', { code, reason, wasClean: true });
    });
  }
}

export class WebSocketPair {
  constructor() {
    const a = new End(), b = new End();
    a.peer = b;
    b.peer = a;
    this[0] = a;
    this[1] = b;
  }
}
