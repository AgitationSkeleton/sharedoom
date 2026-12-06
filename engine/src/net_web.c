//
// [sharedoom] Network module for the browser (Chocolate Doom's net_module_t).
//
// Idea from Cloudflare's doom-wasm (net_websockets.c, GPL-2): the host's
// browser runs net_server as a listen server and every packet goes over a
// WebSocket relay. Here the web shell owns the WebSocket (it is the same
// connection as the room's lobby; src/online/net.js), so this module only
// queues packets and hands them across:
//
//   engine -> shell   Module.onNetSend(peer, bytes)       (sd_net_send below)
//   shell -> engine   _sharedoom_net_buffer() is a scratch buffer the shell
//                     writes a packet into, then _sharedoom_net_recv(peer, len)
//
// A peer is a member's node number in the room: the host is 0, the others
// 1..254. A client only ever talks to peer 0; the server answers each peer.
// Nothing here blocks, and there is no Emscripten WebSocket API or Asyncify.
//
// An online game (doom/sd_online.c) uses the same pipe for its own lockstep
// protocol instead of Chocolate's: it sets net_web_online_recv to take the
// packets and sends with NET_WEB_Send (peer 255 = every member but the host).
//

#ifdef __EMSCRIPTEN__

#include <stdlib.h>
#include <string.h>
#include <emscripten.h>

#include "doomtype.h"
#include "i_system.h"
#include "m_misc.h"
#include "net_defs.h"
#include "net_packet.h"
#include "net_web.h"

#define MAX_PEERS   256
#define QUEUE_SIZE  256
#define MAX_PACKET  16448   // (online snapshots go in 16 KB chunks)

typedef struct
{
    net_packet_t *packet;
    int peer;
} queued_t;

static queued_t queue[QUEUE_SIZE];
static int queue_head, queue_tail;

// One address per peer, never freed: the net code compares addresses by
// pointer, so a peer must always map to the same one.
static net_addr_t addrs[MAX_PEERS];
static int addr_peer[MAX_PEERS];

static byte recv_buffer[MAX_PACKET];

EM_JS(void, sd_net_send, (int peer, const byte *data, int len), {
    if (Module.onNetSend) Module.onNetSend(peer, HEAPU8.slice(data, data + len));
});

EM_JS(void, sd_net_event, (const char *what, const char *detail), {
    if (Module.onNetEvent) Module.onNetEvent(UTF8ToString(what), detail ? UTF8ToString(detail) : "");
});

void NET_WEB_Event(const char *what, const char *detail)
{
    sd_net_event(what, detail);
}

void (*net_web_online_recv)(int peer, const byte *data, int len) = NULL;

void NET_WEB_Send(int peer, const byte *data, int len)
{
    sd_net_send(peer, data, len);
}

static net_addr_t *PeerAddress(int peer)
{
    net_addr_t *addr;

    if (peer < 0 || peer >= MAX_PEERS)
    {
        return NULL;
    }
    addr = &addrs[peer];
    if (addr->module == NULL)
    {
        addr->module = &net_web_module;
        addr->refcount = 0;
        addr_peer[peer] = peer;
        addr->handle = &addr_peer[peer];
    }
    return addr;
}

// ---- the shell's side ------------------------------------------------------

EMSCRIPTEN_KEEPALIVE byte *sharedoom_net_buffer(void)
{
    return recv_buffer;
}

EMSCRIPTEN_KEEPALIVE int sharedoom_net_buffer_size(void)
{
    return MAX_PACKET;
}

// A packet from a peer is in the buffer.
EMSCRIPTEN_KEEPALIVE void sharedoom_net_recv(int peer, int len)
{
    net_packet_t *packet;
    int next = (queue_tail + 1) % QUEUE_SIZE;

    if (len <= 0 || len > MAX_PACKET || peer < 0 || peer >= MAX_PEERS)
    {
        return;
    }
    if (net_web_online_recv != NULL)
    {
        net_web_online_recv(peer, recv_buffer, len);   // [sharedoom] online lockstep
        return;
    }
    if (next == queue_head)
    {
        return;     // full: dropped, as on a real network (the net code resends)
    }
    packet = NET_NewPacket(len);
    memcpy(packet->data, recv_buffer, len);
    packet->len = len;
    queue[queue_tail].packet = packet;
    queue[queue_tail].peer = peer;
    queue_tail = next;
}

// ---- net_module_t -------------------------------------------------------------

static boolean NET_WEB_InitClient(void)
{
    return true;
}

static boolean NET_WEB_InitServer(void)
{
    return true;
}

static void NET_WEB_SendPacket(net_addr_t *addr, net_packet_t *packet)
{
    if (addr == NULL || addr->handle == NULL || addr->module != &net_web_module)
    {
        return;     // (the broadcast address: no LAN in a browser)
    }
    sd_net_send(*(int *) addr->handle, packet->data, (int) packet->len);
}

static boolean NET_WEB_RecvPacket(net_addr_t **addr, net_packet_t **packet)
{
    if (queue_head == queue_tail)
    {
        return false;
    }
    *packet = queue[queue_head].packet;
    *addr = PeerAddress(queue[queue_head].peer);
    queue_head = (queue_head + 1) % QUEUE_SIZE;
    return true;
}

static void NET_WEB_AddrToString(net_addr_t *addr, char *buffer, int buffer_len)
{
    M_snprintf(buffer, buffer_len, "room peer %d", *(int *) addr->handle);
}

static void NET_WEB_FreeAddress(net_addr_t *addr)
{
    // (static: see PeerAddress)
}

// "0" is the host; a client resolves only that.
static net_addr_t *NET_WEB_ResolveAddress(const char *address)
{
    if (address == NULL)
    {
        return NULL;
    }
    return PeerAddress(atoi(address));
}

net_module_t net_web_module =
{
    NET_WEB_InitClient,
    NET_WEB_InitServer,
    NET_WEB_SendPacket,
    NET_WEB_RecvPacket,
    NET_WEB_AddrToString,
    NET_WEB_FreeAddress,
    NET_WEB_ResolveAddress,
};

#endif // __EMSCRIPTEN__
