# Local play: LAN and Bluetooth

(The same document in ShareQuake and ShareDoom: both apps work this way. In ShareDoom the room
server's game packets go through the room's own socket, so the engine-broker part does not apply.)

ShareQuake and ShareDoom can host and join games over the local network (Wi-Fi or wired LAN) and
over Bluetooth, without the internet room server. It works only in the apps (desktop, Android):
a web page can neither listen for connections nor search the network. On the website the LAN
and Bluetooth tabs say so and link to the apps.

## How it works

The room server (`server/src/room.js`, a Cloudflare Durable Object) is plain JavaScript. For a
local game, the **host's page runs it**: `server/src/lan.js` wraps it with stand-ins for the
Workers runtime and is bundled into the site (`dist/lan/lanserver.js`). Everything else keeps
speaking the room server's own protocol. The pages only change which server they talk to:

- online: `https://sharequakeserver.viosarcade.xyz` (as before)
- local: `link://self` (this page hosts) or `link://<kind>/<target>` (another device's host),
  where kind is `lan` or `bt` and target is what the native layer's `found` event named.

`src/online/link.js` makes `link://` URLs work: `linkFetch(url, init)` for the room's HTTP
requests, and `window.WebSocket` is wrapped so that `new WebSocket('link://...')` gives a socket
that behaves like a WebSocket (readyState, binaryType 'arraybuffer', send, close, onopen /
onmessage / onclose / onerror and addEventListener, protocol, bufferedAmount). Any other URL
still makes a real WebSocket. `link://self` is served by the in-page server directly; any other
`link://` URL goes over one native connection per target device, which carries any number of
channels.

The host's room list entry (the one `tellLobby` sends the master server) becomes its local
advert: the LAN beacon, and the answer to a Bluetooth INFO request. Joining needs no code: the
advert carries it, and the list joins by it. Rooms are `public` or `password` (no invite-only,
which would never be listed). When the host leaves, the room closes (the room lives on the host).

## The stream protocol (page to page, over any native connection)

Every native connection is a byte stream. Both ends cut it into frames:

    [u32 LE n][u16 LE chan][u8 op][payload: n - 3 bytes]        n <= 1 MiB + 3

| op | name      | chan | payload |
|----|-----------|------|---------|
| 1  | HELLO     | 0    | JSON `{app: 'sharequake'|'sharedoom', v: 1}`; both ends send it first; another app or version closes the connection |
| 2  | INFO_REQ  | 0    | empty |
| 3  | INFO      | 0    | JSON: the advert, or `{}` when not hosting |
| 4  | HTTP_REQ  | n    | JSON `{method, path, body}` (body a string or null) |
| 5  | HTTP_RES  | n    | JSON `{status, body}` (body a string) |
| 6  | WS_OPEN   | n    | JSON `{path, protocols: [...]}` |
| 7  | WS_OPENED | n    | JSON `{protocol}` |
| 8  | WS_TEXT   | n    | UTF-8 |
| 9  | WS_BIN    | n    | bytes |
| 10 | WS_CLOSE  | n    | `[u16 LE code][UTF-8 reason]` |

The joiner picks channel numbers (1..65535, never reused on one connection). Closing the native
connection closes all its channels (code 1006).

## The native layer, as the page sees it

The page reaches it through `src/online/native-link.js`, which hides which app it is in:
`window.sharequakeApp.link` / `window.sharedoomApp.link` (Electron, `client/preload.js`) or the
Capacitor plugin `ShareLink` (Android). Both have the same methods; every one returns a Promise.

    caps()                      -> {lan: bool, bt: bool, btWhy?: string}   (btWhy: why not, for people)
    hostStart({kind, name})     -> {ok, error?}       listen; LAN: also broadcast the beacon
    hostAdvert({kind, advert})  -> {ok}               advert: a string (JSON, at most 1200 bytes)
    hostStop({kind})            -> {ok}
    scanStart({kind})           -> {ok, error?}       start finding hosts
    scanStop({kind})            -> {ok}
    connect({kind, target})     -> {ok, conn?, error?}
    send({conn, data})          -> {ok}               data: Uint8Array (Electron) / base64 (Android)
    close({conn})               -> {ok}
    onEvent(listener)           (Electron) / addListener('event', listener) (Android)

Events (one listener for all):

    {type: 'found', kind, target, name, advert?}   a host (LAN: advert from its beacon, again on every change)
    {type: 'lost', kind, target}                   not heard from for 6 s (LAN) / gone (Bluetooth)
    {type: 'conn', kind, conn, peer}               a device connected to our host (peer: its address)
    {type: 'data', conn, data}                     bytes, in order (Uint8Array / base64)
    {type: 'close', conn, error?}                  the connection ended (either side)
    {type: 'error', kind, error}                   hosting or scanning stopped working

`conn` numbers are unique across kinds for the app's life. Both native layers also:
- send a `close` event when the page itself called `close({conn})` (closing twice is harmless);
- close the connections a host accepted when `hostStop` is called (the room lives on the host, so
  the page sends the room's goodbyes first and calls `hostStop` a moment later);
- answer `caps()` with `lan: true` always;
- name a LAN host (`found`'s `name`) from its advert (desktop) or by its address (Android); the
  page shows the advert's room and host names either way. Data is delivered in order with
nothing lost (TCP and RFCOMM are both reliable streams); the page does the framing.

### LAN

- The host listens on TCP (any free port, all interfaces) and, every 1.5 s and at once on
  `hostAdvert`, broadcasts a UDP beacon to port **26271** (ShareQuake) / **26261** (ShareDoom),
  to 255.255.255.255 and to every IPv4 interface's own broadcast address:
  `SQLAN1 <tcp port> <advert>` / `SDLAN1 <tcp port> <advert>` (UTF-8, the advert JSON last).
- Scanning listens on that UDP port (address reuse on, so several apps on one machine can) and
  reports each `<sender address>:<tcp port>` as a target; `found` again whenever its advert
  changes; `lost` after 6 s of silence. A host also hears its own beacon: that is fine (the page
  hides its own room).
- Android holds a Wi-Fi MulticastLock while scanning (else broadcasts are dropped).

### Bluetooth

Bluetooth Classic RFCOMM, the one transport every platform can serve and connect to.
Service UUIDs: ShareQuake `5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de001`, ShareDoom
`5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de002`. Service name: "ShareQuake" / "ShareDoom".

- Hosting publishes the service (SDP) and accepts connections (insecure where the platform has
  that: no pairing asked for), and makes the device discoverable where the platform allows it
  (Android asks the user, for 300 s; Linux sets the adapter discoverable; Windows and macOS are
  discoverable while their Bluetooth settings are open, so the page says so).
- Scanning reports paired devices and devices found by inquiry, as targets (the device address,
  `AA:BB:CC:DD:EE:FF`), `name` the device's name. Where the platform can tell from SDP that a
  device does not offer the service, it is left out. The page connects to each one and sends
  INFO_REQ for the room; the connection stays open while the list is shown and is reused to join.

### Electron (client/)

`client/link.js` in the main process: LAN with Node's `net` and `dgram`; Bluetooth through a
small helper program per OS (`client/native/`), run when Bluetooth is first used, spoken to over
its stdin/stdout:

    [u32 LE n][u8 type][payload: n - 1 bytes]
    to the helper:   1 caps   2 host {uuid, name} (JSON)   3 hoststop   4 scan   5 scanstop
                     6 connect {target} (JSON, with a request id: {id, target})   7 send [u32 conn][bytes]   8 close [u32 conn]
    from the helper: 101 caps {bt, why} (JSON)   102 found {target, name}   103 lost {target}
                     104 conn [u32 conn][UTF-8 peer]   105 data [u32 conn][bytes]   106 close [u32 conn][UTF-8 error]
                     107 connected {id, conn, error?} (JSON)   108 error {error} (JSON)   109 log (UTF-8)

The helper gets the service UUID and name on its command line (`<exe> <uuid> <name>`): scan and
connect carry none. Host and scan have no reply: `hostStart` / `scanStart` for Bluetooth ask
`caps` first, and later failures arrive as `error` events.

Helpers: Windows `bt-win.c` (Winsock AF_BTH + WSASetService), Linux `bt-linux.c` (BlueZ over
D-Bus: ProfileManager1.RegisterProfile for SDP and connections, Adapter1 for discovery),
macOS `bt-mac.m` (IOBluetooth). Built in CI on each OS's runner and shipped as
`extraResources`; a missing or failing helper makes `caps()` say Bluetooth is not available.

### Android (mobile/)

`LinkPlugin.java` (Capacitor plugin `ShareLink`): LAN with ServerSocket / DatagramSocket;
Bluetooth with BluetoothAdapter `listenUsingInsecureRfcommWithServiceRecord` and
`createInsecureRfcommSocketToServiceRecord`, discovery with `startDiscovery` plus bonded
devices (`fetchUuidsWithSdp` where it helps). Runtime permissions: BLUETOOTH_SCAN,
BLUETOOTH_CONNECT, BLUETOOTH_ADVERTISE (Android 12+), ACCESS_FINE_LOCATION (Android 11 and
older, for discovery). The plugin asks for them when Bluetooth is first used.

## Tests

- `tools/verify/lan.py`: two headless pages host, find, join and play over LAN and Bluetooth, with
  `tools/verify/fakelink.js` as their native layer and `tools/verify/linkrelay.mjs` as the network;
  `--real` sends LAN through the desktop app's own `client/link.js` (TCP and UDP on 127.0.0.1).
- `client/test/link.test.js` (`npm test` in client/): the desktop LAN code, and the Bluetooth
  plumbing against a fake helper.
- `mobile/android/app/src/test/.../LinkBeaconTest.java`: the Android beacon and found/lost logic.
- `node tools/build_lan.mjs --check`: src/online/lanserver.js is built from the current server/src.

Real Bluetooth between devices, and LAN between separate machines, are tested by hand only.
