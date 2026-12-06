// ShareDoom's server: one Cloudflare Worker.
//
//   /lobbies            the online game's master server: every listed room (lobby.js)
//   /rooms/...          a room: made, joined over a WebSocket, its game relayed (room.js)
//   /wads/...           WAD downloads and idgames search for the pages (wads.js)
//   /ghosts...          Ultra Nightmare's death ghosts (ghosts.js)
//   /scores...          High Scores (scores.js)
//   /health             that the server is up

import { preflight, json, text } from './http.js';
import { handleLobbies } from './lobby.js';
import { handleRooms } from './room.js';
import { handleWads } from './wads.js';
import { handleGhosts } from './ghosts.js';
import { handleScores } from './scores.js';

export { Lobby } from './lobby.js';
export { Room } from './room.js';
export { Ghosts } from './ghosts.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return preflight(env, request);
    try {
      if (url.pathname === '/lobbies') return await handleLobbies(request, env);
      if (url.pathname === '/rooms' || url.pathname.startsWith('/rooms/')) return await handleRooms(request, env, url);
      if (url.pathname.startsWith('/wads/') || url.pathname === '/wads') return await handleWads(request, env, url);
      if (url.pathname === '/ghosts' || url.pathname === '/ghosts/start') return await handleGhosts(request, env, url);
      if (url.pathname === '/scores' || url.pathname.startsWith('/scores/')) return await handleScores(request, env, url);
      if (url.pathname === '/health') return json(env, request, { ok: true, time: Date.now() });
      if (url.pathname === '/') return text(env, request, 'ShareDoom server. The game is at https://doom.viosarcade.xyz/\n');
      return json(env, request, { error: 'not found' }, 404);
    } catch (e) {
      // (what went wrong stays in the server's own log: no internals in a reply)
      console.error(e);
      return json(env, request, { error: 'server' }, 500);
    }
  },
};
