# ShareDoom server

One Cloudflare Worker (`sharedoom-server`, address `https://sharedoom-server.viosarcade.workers.dev`; the custom domain `sharedoomserver.viosarcade.xyz` comes later, once approved):

- **Master server** (`GET /lobbies`): public and password rooms, kept by the `Lobby` Durable Object.
- **Rooms** (`POST /rooms`, `GET /rooms/CODE`, WebSocket `/rooms/CODE/ws`): a `Room` Durable
  Object per room: the lobby (up to 4 players, splitscreen members, bots by quota, privacy, ready,
  host start, kick, chat), drop-in during a game, and a relay of the game's packets between the
  host's browser (whose engine is the game's clock) and the others, plus WAD transfers host ->
  member. The room stays open until its host leaves. The protocol is described at the top of
  `src/room.js`; the engine's side is `engine/src/doom/sd_online.c`.
- **Death ghosts** (`POST /ghosts/start`, `POST /ghosts`, `GET /ghosts?iwad=&map=`): Ultra
  Nightmare deaths, kept by the `Ghosts` Durable Object (newest 200 per map, 30 days). See the
  top of `src/ghosts.js`.
- **High Scores** (`POST /scores/start`, `POST /scores`, `GET /scores?table=level|un|dm&period=week|all`):
  finished levels, Ultra Nightmare finishes and deathmatch results, in the same Durable Object.
  Admin: `GET /scores/admin`, `POST /scores/admin/remove` with `Authorization: Bearer <SCORES_ADMIN>`;
  `tools/scores-admin.mjs` (list / remove) reads the token from `../../secrets/sharedoom-scores-admin.txt`.
  See the top of `src/scores.js`.
- **Secrets**: `DISCORD_WEBHOOK`, `NAME_RULES` (the name rules, JSON) and `SCORES_ADMIN`, each with
  `npx wrangler secret put NAME`; none of them is ever in this repository.
- **Log**: lobby events go to a Discord webhook, the `DISCORD_WEBHOOK` secret
  (`npx wrangler secret put DISCORD_WEBHOOK`). It is never in this repository; without it nothing
  is sent.

Pages allowed to use it are in `ALLOWED_ORIGINS` (`wrangler.jsonc`).

## Test

```
cd server
npm install            # or set WRANGLER_JS to an installed wrangler's bin/wrangler.js
npm test               # starts wrangler dev on 127.0.0.1:8801 with a mock webhook on 8802
                       # (PORT / HOOK_PORT change them; WRANGLER_JS points at another wrangler)
```

## Deploy

Not deployed yet: only on the owner's go-ahead. Then `npx wrangler deploy` here (the Cloudflare
account with the `viosarcade.xyz` zone), and `wrangler secret put DISCORD_WEBHOOK`.
