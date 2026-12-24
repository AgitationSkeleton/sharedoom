// The room server in the host's page, for a local game (LAN or Bluetooth: docs/LINK.md). The
// same room.js as online, with stand-ins for what the Workers runtime gives it (lan-shim.js): one
// Room for each code, a master server that keeps only this page's rooms and hands their list
// entry to the page as its advert. The page (src/online/link.js) brings it requests and
// WebSockets: its own, and other devices' over the native connections.
// tools/build_lan.mjs bundles this into src/online/lanserver.js.

import { handleRooms, Room } from './room.js';

/**
 * @param {{advert?: (entry: object|null) => void}} opts  advert: this page's room as the lists show
 *   it, whenever it changes (null: no room, or not listed)
 */
export function createLanServer({ advert = () => {} } = {}) {
  const rooms = new Map();                  // code -> Room
  const listed = new Map();                 // code -> list entry
  const env = { ALLOWED_ORIGINS: '*' };
  let stopped = false;

  const lobby = {
    async allowMake() { return true; },
    async update(entry) {
      if (!entry || !entry.code || stopped) return;      // (nothing more once the host has gone)
      if (entry.closed) listed.delete(entry.code); else listed.set(entry.code, entry);
      advert(listed.values().next().value || null);
    },
    async list() { return [...listed.values()]; },
  };
  env.LOBBY = { idFromName: (n) => n, get: () => lobby };

  const ctx = {
    waitUntil() {},
    blockConcurrencyWhile: (f) => f(),
    storage: {
      async setAlarm() {}, async deleteAlarm() {}, async getAlarm() { return null; },
      async get() { return undefined; }, async put() {}, async delete() {}, async list() { return new Map(); },
    },
  };
  env.ROOM = {
    idFromName: (n) => n,
    get(code) {
      let r = rooms.get(code);
      if (!r) rooms.set(code, (r = new Room(ctx, env)));
      return r;
    },
  };

  const request = (method, path, body, headers = {}, ip = '') => ({
    url: 'http://lan.invalid' + path, method, cf: undefined,
    headers: new Headers({ Origin: 'link://lan', 'CF-Connecting-IP': ip || '0.0.0.0', ...headers }),
    async json() { return JSON.parse(body || 'null'); },
    async text() { return body || ''; },
  });

  async function route(req) {
    const url = new URL(req.url);
    if (url.pathname === '/lobbies') return { status: 200, body: JSON.stringify({ rooms: await lobby.list() }) };
    if (url.pathname === '/rooms' || url.pathname.startsWith('/rooms/')) return handleRooms(req, env, url);
    return { status: 404, body: '{"error":"not found"}' };
  }

  return {
    /** An HTTP request: {status, body (a string)}. */
    async request({ method = 'GET', path, body = null, ip = '' }) {
      try {
        const res = await route(request(method, path, body, body ? { 'Content-Type': 'application/json' } : {}, ip));
        return { status: res.status, body: typeof res.text === 'function' ? await res.text() : res.body };
      } catch (e) {
        console.error(e);
        return { status: 500, body: '{"error":"server"}' };
      }
    },
    /** A WebSocket: {socket, protocol} (the end the asker uses), or {error}. */
    async open({ path, protocols = [], ip = '' }) {
      try {
        const res = await route(request('GET', path, null, {
          Upgrade: 'websocket', ...(protocols.length ? { 'Sec-WebSocket-Protocol': protocols.join(', ') } : {}),
        }, ip));
        if (res.status !== 101 || !res.webSocket) return { error: res.status };
        return { socket: res.webSocket, protocol: res.headers?.get?.('Sec-WebSocket-Protocol') || '' };
      } catch (e) {
        console.error(e);
        return { error: 500 };
      }
    },
    /**
     * The host is going: everyone is told (bye {reason}: the pages then don't try to reconnect, as
     * they do for a connection that drops) and their sockets close, every room with them.
     */
    stop(reason = 'host-left') {
      stopped = true;
      for (const r of rooms.values()) {
        for (const t of Object.values(r.timers || {})) { if (typeof t !== 'object' || !t) { clearTimeout(t); clearInterval(t); } }
        for (const t of Object.values(r.timers?.grace || {})) clearTimeout(t);
        for (const m of r.members?.values?.() || []) {
          if (!m.ws) continue;
          try { m.ws.send(JSON.stringify({ type: 'bye', reason })); } catch { /* gone */ }
          try { m.ws.close(4010, reason); } catch { /* gone */ }
        }
        for (const c of r.waiting || []) { try { c.ws.close(4010, reason); } catch { /* gone */ } }
        r.room = null;
      }
      rooms.clear();
      listed.clear();
      advert(null);
    },
    rooms,
  };
}
