# Chocolate Doom relay

Browsers can't send UDP, and neither can Cloudflare Workers. ShareDoom's **Chocolate Doom
Servers** screen talks to Chocolate Doom servers (and Crispy, Woof, Strawberry and other forks
that speak the `CHOCOLATE_DOOM_0` protocol) through this relay. One file,
`chocolate-relay.mjs`. It needs Node 18 or later and no npm packages.

```
node relay/chocolate-relay.mjs                  # ws://0.0.0.0:8790, polls master.chocolate-doom.org
node relay/chocolate-relay.mjs --help
```

## What it does

- **WebSocket to UDP.** Each WebSocket gets its own UDP socket, so a server sees an ordinary
  client for each browser.
- **`GET /servers`.** The relay asks `master.chocolate-doom.org:2342` for its list every 30 s
  (NET_MASTER_PACKET_TYPE_QUERY), then queries each server (NET_PACKET_TYPE_QUERY). It returns:
  ```json
  { "now": 0, "master": "master.chocolate-doom.org:2342",
    "servers": [ { "addr": "1.2.3.4:2342", "name": "...", "state": 0, "players": 1, "max": 4,
                   "gamemode": 2, "gamemission": 1, "game": "doom2", "version": "Crispy Doom 7.1.0",
                   "protocol": "CHOCOLATE_DOOM_0", "firstSeen": 0, "lastSeen": 0,
                   "pinned": true, "alias": "play.viosarcade.xyz:2342" } ] }
  ```
  - Pinned servers are always queried and listed first.
  - `state`: 0 waiting, 1 starting, 2 in game.
  - `firstSeen` is when this relay first heard from the server. Chocolate servers don't report
    their uptime, so the page shows it as "Seen 3h".
  - The page measures its own ping through its relay socket.
- **`GET /health`** returns `ok`.

## Frame format

Binary WebSocket messages, both ways:

```
[n: u8][n bytes: address, ASCII "host:port"][UDP payload]
```

- **Browser to relay:** send the payload to that address.
- **Relay to browser:** a packet from that address. It's written exactly as the browser wrote it,
  e.g. `play.viosarcade.xyz:2342`, when it came from the IP that name resolved to.
- **`n = 0`:** a control message from the relay, as JSON text:
  `{"error":"denied"|"rate"|"size"|"resolve","addr":"host:port"}`.

## Limits (anti-abuse)

| Limit | Default | Option |
|---|---|---|
| UDP payload | 1400 bytes | - |
| Destinations | the master, servers the master lists, pinned servers, `--allow` | `--allow H:P,...`, `--open-ports P,...` |
| Private or loopback destinations | refused (master list and `--open-ports`) | `--allow-private` |
| `--open-ports` hosts that never answer | 32 packets a minute from all browsers together, until the host answers | - |
| Packets to the master | only a client's: QUERY, GET_METADATA, SIGN_START, SIGN_END, NAT_HOLE_PUNCH (never ADD) | - |
| Host names | looked up only if they are the master's, a pin's or in `--allow` (or the port is an `--open-ports` one); 1000 cached | - |
| Replies | only from addresses this socket sent to | - |
| Rate per connection | 200 packets/s, 200 KB/s (2x burst) | `--pps`, `--bps` |
| Idle timeout | 120 s without a frame | `--idle` |
| Origins | `https://doom.viosarcade.xyz`, `http://localhost:*`, `http://127.0.0.1:*`, `https://localhost[:*]`, `app://game`, `capacitor://localhost` | `--origins`, `--add-origin` |
| Connections | 200 total, 8 per IP (an IPv6 /64 counts as one IP) | `--max-conns`, `--max-per-ip` |
| WebSocket frame | 2048 bytes; no 64-bit lengths, no extensions; control frames <= 125 bytes, unfragmented; pings count as packets | - |
| Data queued for a browser that does not read | replies dropped past 512 KB, connection cut past 1 MB | - |
| HTTP request headers | 8 KB, within 10 s | - |

- **Direct address entry.** A private server that isn't on the master can be added on the page.
  The relay only lets that address through if it's in `--allow`, or if its port is in
  `--open-ports` and its IP is public.
- **Behind cloudflared,** add `--trust-proxy` so the per-IP cap uses `CF-Connecting-IP`. The
  header is believed only from loopback peers (cloudflared on the same machine); anyone connecting
  directly is counted by their own address, so a relay that is also reachable from outside
  cannot be fooled by a forged header.

## The page's side

- `src/online/choco.js` holds `RELAY_DEFAULT`, which is `ws://localhost:8790` for local testing.
  Set it to the production URL once the relay is deployed (marked TODO).
- `?relay=ws://host:port` overrides it for one visit.
- The production site is https, so it needs **wss://**. Cloudflare Tunnel provides that.

## Running on Windows

`run-relay.bat` starts the relay in the foreground with the defaults. Edit the `ARGS` line in it
if needed.

### As a service with NSSM

```
nssm install ChocolateRelay "C:\Program Files\nodejs\node.exe" "C:\path\to\relay\chocolate-relay.mjs" --host 127.0.0.1 --trust-proxy
nssm set ChocolateRelay AppDirectory C:\path\to\relay
nssm set ChocolateRelay AppStdout C:\path\to\relay\relay.log
nssm set ChocolateRelay AppStderr C:\path\to\relay\relay.log
nssm set ChocolateRelay AppRotateFiles 1
nssm set ChocolateRelay AppRotateBytes 1048576
nssm start ChocolateRelay
```

### Or Task Scheduler at boot

Use an elevated prompt:

```
schtasks /Create /TN "Chocolate Relay" /SC ONSTART /RU SYSTEM /RL HIGHEST ^
  /TR "\"C:\path\to\relay\run-relay.bat\""
```

### Firewall

The relay only needs outbound UDP, plus inbound TCP 8790 if browsers reach it directly. With
Cloudflare Tunnel, no inbound port is needed at all. It can then listen on loopback only:
`--host 127.0.0.1`.

## Cloudflare Tunnel (wss://chocorelay.viosarcade.xyz)

The production site is served over https, so browsers will only open `wss://` sockets.
`cloudflared` gives the relay a TLS name on the viosarcade.xyz zone without opening a port.

1. Install `cloudflared` on the relay's machine and log in. This picks the zone:
   ```
   cloudflared tunnel login
   cloudflared tunnel create chocorelay
   cloudflared tunnel route dns chocorelay chocorelay.viosarcade.xyz
   ```
2. Write `%USERPROFILE%\.cloudflared\config.yml`:
   ```yaml
   tunnel: chocorelay
   credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json
   ingress:
     - hostname: chocorelay.viosarcade.xyz
       service: http://127.0.0.1:8790
     - service: http_status:404
   ```
   WebSockets pass through as they are.
3. Run it as a service: `cloudflared service install`. Or test it first with
   `cloudflared tunnel run chocorelay`.
4. Start the relay with `--host 127.0.0.1 --trust-proxy`. Check
   `https://chocorelay.viosarcade.xyz/servers`.
5. In `src/online/choco.js`, set `RELAY_DEFAULT = 'wss://chocorelay.viosarcade.xyz'`.

The relay polls the master itself. The user's own server, `play.viosarcade.xyz:2342`
("Vio's Arcade ChocDoom"), is pinned by default (`--pin`, `--pin-name`). If the relay runs on the
same machine as that server, the master may list that machine's public IP. Pinning matches the name too,
so the server is still marked.

## Tests

`node relay/test/security.mjs` runs the security checks (docs/SECURITY-REVIEW-CLIENT.md) against
local relays on 127.0.0.1:8894 and :8895, a fake master and local UDP listeners.

`tools/verify/chocolate.py` starts this relay with `--master` pointing at a fake master and
`--allow-private`. It runs against local copies of `crispy-server.exe` and `chocolate-doom.exe`
with `-privateserver`. The tests never touch the real master.

## On the server (pm2 + Cloudflare Tunnel)

1. `setup-tunnel.bat` (once): installs cloudflared if missing, signs in (pick viosarcade.xyz),
   creates the `chocorelay` tunnel and the `chocorelay.viosarcade.xyz` DNS name.
2. `setup-relay-pm2.bat` (any time): installs pm2 if missing, (re)starts `chocorelay` (the relay,
   via `relay-pm2.cjs`) and `chocotunnel` (`cloudflared tunnel run --url http://127.0.0.1:8790`),
   then `pm2 save`.
3. Shortcut to `start-relay.bat` in the startup folder: `pm2 resurrect` after a reboot.

Check: https://chocorelay.viosarcade.xyz/servers
