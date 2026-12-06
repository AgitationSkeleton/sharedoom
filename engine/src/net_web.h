//
// [sharedoom] Network module for the browser: packets travel through the web
// shell's room WebSocket (src/online/net.js), which the Cloudflare ROOM
// Durable Object relays between the members. See net_web.c.
//

#ifndef NET_WEB_H
#define NET_WEB_H

#include "net_defs.h"

#ifdef __EMSCRIPTEN__
extern net_module_t net_web_module;

// The host's own node number in the room; every other member has its own
// (1..254), given by the room.
#define NET_WEB_HOST_PEER 0

// The online lockstep's pipe (doom/sd_online.c).
extern void (*net_web_online_recv)(int peer, const byte *data, int len);
void NET_WEB_Send(int peer, const byte *data, int len);

// Tell the shell about the netgame: "connecting", "waiting", "started",
// "disconnected", ... with a detail text (may be NULL).
void NET_WEB_Event(const char *what, const char *detail);
#endif

#endif
