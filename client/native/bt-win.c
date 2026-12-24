/*
 * bt-win.c: the Bluetooth helper for the desktop app on Windows (docs/LINK.md).
 *
 * client/link.js runs it the first time the page uses Bluetooth and speaks to it over
 * stdin/stdout in frames, [u32 LE n][u8 type][n - 1 bytes]:
 *
 *   to it:    1 caps   2 host {uuid, name}   3 hoststop   4 scan   5 scanstop
 *             6 connect {id, target}   7 send [u32 conn][bytes]   8 close [u32 conn]
 *   from it:  101 caps {bt, why}   102 found {target, name}   103 lost {target}
 *             104 conn [u32 conn][peer]   105 data [u32 conn][bytes]
 *             106 close [u32 conn][error]   107 connected {id, conn, error?}
 *             108 error {error}   109 log (text)
 *
 *   bt-win.exe <service uuid> <service name>     (link.js passes the app's)
 *
 * Bluetooth Classic RFCOMM through Winsock (AF_BTH):
 * - hosting: a socket bound to BT_PORT_ANY (Windows picks the channel), published with
 *   WSASetService, which writes the SDP record (service class = the app's UUID) that joiners
 *   look up. No authentication is asked for (SO_BTH_AUTHENTICATE is left off), so nobody has to
 *   pair. The radio is also made discoverable while hosting (BluetoothEnableDiscovery; put back
 *   as it was afterwards), where Windows lets a program do that.
 * - scanning: paired devices at once (BluetoothFindFirstDevice), then inquiries one after
 *   another (WSALookupServiceBegin over LUP_CONTAINERS with LUP_FLUSHCACHE). A device found by
 *   inquiry is asked over SDP whether it offers the service: if it says no, it is left out (and
 *   asked again every few rounds, in case it starts hosting); if it cannot be asked, it is
 *   reported. A device not seen in two inquiries in a row (and not paired) is lost.
 * - connecting: by service class UUID with port 0, so Windows does the SDP lookup.
 * - one thread reads each connection; the main thread reads stdin; frames out are written
 *   under a lock. Sends are blocking writes from the main thread (RFCOMM is a stream with flow
 *   control; a peer that stops reading stalls the others, which is fine for a game lobby).
 *
 * Built by client/native/build.js (MSVC: cl /O2 bt-win.c ws2_32.lib bthprops.lib; MinGW:
 * gcc -O2 bt-win.c -lws2_32 -lbthprops).
 */

#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <winsock2.h>
#include <ws2bth.h>
#include <windows.h>
#include <bluetoothapis.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#ifdef _MSC_VER
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "bthprops.lib")
#endif

#define MAXCONN 32
#define MAXDEV 64

/* ---- frames out ---- */

static CRITICAL_SECTION out_lock;
static HANDLE out_h;

static void write_all(const void *p, DWORD n) {
    const char *c = (const char *)p;
    while (n) {
        DWORD w = 0;
        if (!WriteFile(out_h, c, n, &w, NULL) || !w) ExitProcess(0);    /* link.js went away */
        c += w;
        n -= w;
    }
}

static void out2(int type, const void *a, uint32_t na, const void *b, uint32_t nb) {
    uint8_t head[5];
    uint32_t n = 1 + na + nb;
    memcpy(head, &n, 4);                                                    /* (x86/ARM: LE) */
    head[4] = (uint8_t)type;
    EnterCriticalSection(&out_lock);
    write_all(head, 5);
    if (na) write_all(a, na);
    if (nb) write_all(b, nb);
    LeaveCriticalSection(&out_lock);
}

static void out_text(int type, const char *s) { out2(type, s, (uint32_t)strlen(s), NULL, 0); }

static void out_conn(int type, uint32_t conn, const void *b, uint32_t nb) { out2(type, &conn, 4, b, nb); }

/* JSON string escaping into dst (always terminated) */
static void json_esc(char *dst, size_t cap, const char *s) {
    size_t o = 0;
    for (; *s && o + 7 < cap; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { dst[o++] = '\\'; dst[o++] = (char)c; }
        else if (c < 0x20) o += sprintf(dst + o, "\\u%04x", c);
        else dst[o++] = (char)c;
    }
    dst[o] = 0;
}

static void out_error(const char *msg) {
    char e[512], j[600];
    json_esc(e, sizeof e, msg);
    snprintf(j, sizeof j, "{\"error\":\"%s\"}", e);
    out_text(108, j);
}

/* ---- tiny JSON reading (link.js's own messages: flat objects of strings and numbers) ---- */

static const char *json_find(const char *j, const char *key) {
    char pat[64];
    const char *p;
    snprintf(pat, sizeof pat, "\"%s\"", key);
    p = strstr(j, pat);
    if (!p) return NULL;
    p += strlen(pat);
    while (*p == ' ' || *p == ':') p++;
    return p;
}

static int json_str(const char *j, const char *key, char *out, size_t cap) {
    const char *p = json_find(j, key);
    size_t o = 0;
    if (!p || *p != '"') return 0;
    for (p++; *p && *p != '"' && o + 1 < cap; p++) {
        if (*p == '\\' && p[1]) p++;
        out[o++] = *p;
    }
    out[o] = 0;
    return 1;
}

static long json_int(const char *j, const char *key) {
    const char *p = json_find(j, key);
    return p ? strtol(p, NULL, 10) : -1;
}

/* ---- addresses, UUIDs, names ---- */

static void addr_str(BTH_ADDR a, char *out) {
    sprintf(out, "%02X:%02X:%02X:%02X:%02X:%02X",
            (unsigned)((a >> 40) & 255), (unsigned)((a >> 32) & 255), (unsigned)((a >> 24) & 255),
            (unsigned)((a >> 16) & 255), (unsigned)((a >> 8) & 255), (unsigned)(a & 255));
}

static int addr_parse(const char *s, BTH_ADDR *a) {
    unsigned b[6];
    int i;
    if (sscanf(s, "%2x:%2x:%2x:%2x:%2x:%2x", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5]) != 6) return 0;
    *a = 0;
    for (i = 0; i < 6; i++) *a = (*a << 8) | b[i];
    return 1;
}

static int guid_parse(const char *s, GUID *g) {
    unsigned long d1;
    unsigned d2, d3, b[8];
    int i;
    if (sscanf(s, "%8lx-%4x-%4x-%2x%2x-%2x%2x%2x%2x%2x%2x", &d1, &d2, &d3,
               &b[0], &b[1], &b[2], &b[3], &b[4], &b[5], &b[6], &b[7]) != 11) return 0;
    g->Data1 = d1;
    g->Data2 = (unsigned short)d2;
    g->Data3 = (unsigned short)d3;
    for (i = 0; i < 8; i++) g->Data4[i] = (unsigned char)b[i];
    return 1;
}

static void utf8_of(const wchar_t *w, char *out, int cap) {
    if (!w || !WideCharToMultiByte(CP_UTF8, 0, w, -1, out, cap, NULL, NULL)) out[0] = 0;
}

static const char *wsa_why(int e) {
    static char buf[64];
    switch (e) {
    case WSAETIMEDOUT: return "timed out";
    case WSAENETDOWN: return "Bluetooth is turned off or its adapter is unplugged";
    case WSAECONNREFUSED: return "refused";
    case WSAEHOSTDOWN: case WSAEHOSTUNREACH: return "the device is out of reach";
    case WSASERVICE_NOT_FOUND: return "the device is not hosting";
    case WSAECONNRESET: case WSAECONNABORTED: return "connection lost";
    case WSAEACCES: return "Bluetooth refused (access denied)";
    default: sprintf(buf, "Bluetooth error %d", e); return buf;
    }
}

/* ---- connections ---- */

static CRITICAL_SECTION conn_lock;
static struct { uint32_t id; SOCKET s; } conns[MAXCONN];
static uint32_t next_conn = 1;

static uint32_t conn_add(SOCKET s) {
    uint32_t id = 0;
    int i;
    EnterCriticalSection(&conn_lock);
    for (i = 0; i < MAXCONN; i++) {
        if (!conns[i].id) { conns[i].id = id = next_conn++; conns[i].s = s; break; }
    }
    LeaveCriticalSection(&conn_lock);
    return id;
}

static SOCKET conn_sock(uint32_t id) {
    SOCKET s = INVALID_SOCKET;
    int i;
    EnterCriticalSection(&conn_lock);
    for (i = 0; i < MAXCONN; i++) if (conns[i].id == id) { s = conns[i].s; break; }
    LeaveCriticalSection(&conn_lock);
    return s;
}

/* forget a connection and close its socket; 1 if it was still there */
static int conn_drop(uint32_t id) {
    int i, had = 0;
    EnterCriticalSection(&conn_lock);
    for (i = 0; i < MAXCONN; i++) {
        if (conns[i].id == id) { closesocket(conns[i].s); conns[i].id = 0; had = 1; break; }
    }
    LeaveCriticalSection(&conn_lock);
    return had;
}

static DWORD WINAPI reader(LPVOID arg) {
    uint32_t id = (uint32_t)(uintptr_t)arg;
    SOCKET s = conn_sock(id);
    char buf[32768];
    const char *why = "";
    for (;;) {
        int n = recv(s, buf, sizeof buf, 0);
        if (n > 0) { out_conn(105, id, buf, (uint32_t)n); continue; }
        if (n < 0) why = wsa_why(WSAGetLastError());
        break;
    }
    /* (closed here by close: link.js has forgotten it, so the 106 is ignored) */
    if (!conn_drop(id)) why = "";
    out_conn(106, id, why, (uint32_t)strlen(why));
    return 0;
}

static void start_reader(uint32_t id) {
    HANDLE t = CreateThread(NULL, 0, reader, (LPVOID)(uintptr_t)id, 0, NULL);
    if (t) CloseHandle(t);
}

/* ---- the service UUID and name ---- */

static GUID svc_guid;
static wchar_t svc_name[128] = L"Share";

/* ---- caps ---- */

static int radio_present(void) {
    BLUETOOTH_FIND_RADIO_PARAMS p = { sizeof p };
    HANDLE radio = NULL;
    HBLUETOOTH_RADIO_FIND f = BluetoothFindFirstRadio(&p, &radio);
    if (!f) return 0;
    CloseHandle(radio);
    BluetoothFindRadioClose(f);
    return 1;
}

static void do_caps(void) {
    SOCKET s;
    if (!radio_present()) {
        out_text(101, "{\"bt\":false,\"why\":\"No Bluetooth adapter was found, or Bluetooth is turned off.\"}");
        return;
    }
    s = socket(AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM);
    if (s == INVALID_SOCKET) {
        out_text(101, "{\"bt\":false,\"why\":\"Windows' Bluetooth sockets are not available.\"}");
        return;
    }
    closesocket(s);
    out_text(101, "{\"bt\":true}");
}

/* ---- hosting ---- */

static SOCKET listen_s = INVALID_SOCKET;
static volatile LONG hosting = 0;
static WSAQUERYSETW svc_set;
static CSADDR_INFO svc_csa;
static SOCKADDR_BTH svc_local;
static int made_discoverable = 0;

static DWORD WINAPI acceptor(LPVOID arg) {
    SOCKET ls = (SOCKET)(uintptr_t)arg;
    for (;;) {
        SOCKADDR_BTH peer;
        int len = sizeof peer;
        SOCKET s = accept(ls, (struct sockaddr *)&peer, &len);
        char a[24];
        uint32_t id;
        if (s == INVALID_SOCKET) {
            if (hosting && listen_s == ls) out_error(wsa_why(WSAGetLastError()));
            return 0;
        }
        id = conn_add(s);
        if (!id) { closesocket(s); continue; }
        addr_str(peer.btAddr, a);
        out_conn(104, id, a, (uint32_t)strlen(a));
        start_reader(id);
    }
}

static void host_stop(void) {
    if (!hosting) return;
    InterlockedExchange(&hosting, 0);
    WSASetServiceW(&svc_set, RNRSERVICE_DELETE, 0);
    closesocket(listen_s);
    listen_s = INVALID_SOCKET;
    if (made_discoverable) { BluetoothEnableDiscovery(NULL, FALSE); made_discoverable = 0; }
}

static void do_host(const char *json) {
    char uuid[64], name[128];
    int len = sizeof svc_local;
    SOCKADDR_BTH sa;
    HANDLE t;
    if (hosting) return;
    if (json_str(json, "uuid", uuid, sizeof uuid)) guid_parse(uuid, &svc_guid);
    if (json_str(json, "name", name, sizeof name)) MultiByteToWideChar(CP_UTF8, 0, name, -1, svc_name, 128);

    listen_s = socket(AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM);
    if (listen_s == INVALID_SOCKET) { out_error(wsa_why(WSAGetLastError())); return; }
    memset(&sa, 0, sizeof sa);
    sa.addressFamily = AF_BTH;
    sa.port = BT_PORT_ANY;
    if (bind(listen_s, (struct sockaddr *)&sa, sizeof sa) || listen(listen_s, 4) ||
        getsockname(listen_s, (struct sockaddr *)&svc_local, &len)) {
        out_error(wsa_why(WSAGetLastError()));
        closesocket(listen_s);
        listen_s = INVALID_SOCKET;
        return;
    }
    /* the SDP record: our service class and where to connect (the channel Windows picked) */
    memset(&svc_set, 0, sizeof svc_set);
    memset(&svc_csa, 0, sizeof svc_csa);
    svc_csa.LocalAddr.lpSockaddr = (LPSOCKADDR)&svc_local;
    svc_csa.LocalAddr.iSockaddrLength = sizeof svc_local;
    svc_csa.iSocketType = SOCK_STREAM;
    svc_csa.iProtocol = BTHPROTO_RFCOMM;
    svc_set.dwSize = sizeof svc_set;
    svc_set.lpszServiceInstanceName = svc_name;
    svc_set.lpServiceClassId = &svc_guid;
    svc_set.dwNameSpace = NS_BTH;
    svc_set.dwNumberOfCsAddrs = 1;
    svc_set.lpcsaBuffer = &svc_csa;
    if (WSASetServiceW(&svc_set, RNRSERVICE_REGISTER, 0)) {
        out_error(wsa_why(WSAGetLastError()));
        closesocket(listen_s);
        listen_s = INVALID_SOCKET;
        return;
    }
    InterlockedExchange(&hosting, 1);
    BluetoothEnableIncomingConnections(NULL, TRUE);
    if (!BluetoothIsDiscoverable(NULL) && BluetoothEnableDiscovery(NULL, TRUE)) made_discoverable = 1;
    {
        char log[96];
        sprintf(log, "hosting on RFCOMM channel %lu", (unsigned long)svc_local.port);
        out_text(109, log);
    }
    t = CreateThread(NULL, 0, acceptor, (LPVOID)(uintptr_t)listen_s, 0, NULL);
    if (t) CloseHandle(t);
}

/* ---- scanning ---- */

static volatile LONG scan_gen = 0;      /* a scan thread runs while this is its own number */
static volatile LONG scanning = 0;

typedef struct {
    BTH_ADDR addr;
    char name[248];
    int paired, reported, seen, sdp, sdp_round;     /* sdp: 1 offers it, -1 does not, 0 unknown */
} Dev;

static void report(LONG gen, Dev *d, int found) {
    char a[24], j[700], n[600];
    if (scan_gen != gen || !scanning) return;
    addr_str(d->addr, a);
    if (found) {
        json_esc(n, sizeof n, d->name[0] ? d->name : a);
        snprintf(j, sizeof j, "{\"target\":\"%s\",\"name\":\"%s\"}", a, n);
        out_text(102, j);
    } else {
        snprintf(j, sizeof j, "{\"target\":\"%s\"}", a);
        out_text(103, j);
    }
}

static Dev *dev_get(Dev *devs, int *ndev, BTH_ADDR a) {
    int i;
    for (i = 0; i < *ndev; i++) if (devs[i].addr == a) return &devs[i];
    if (*ndev >= MAXDEV) return NULL;
    memset(&devs[*ndev], 0, sizeof(Dev));
    devs[*ndev].addr = a;
    return &devs[(*ndev)++];
}

/* Does the device offer our service? SDP query by service class: 1 yes, -1 no, 0 cannot tell. */
static int sdp_offers(BTH_ADDR a) {
    WSAQUERYSETW q;
    HANDLE h;
    wchar_t ctx[32];
    char s[24];
    union { WSAQUERYSETW q; char raw[4096]; } res;
    DWORD len = sizeof res;
    int r;
    addr_str(a, s);
    swprintf(ctx, 32, L"(%hs)", s);
    memset(&q, 0, sizeof q);
    q.dwSize = sizeof q;
    q.lpServiceClassId = &svc_guid;
    q.dwNameSpace = NS_BTH;
    q.lpszContext = ctx;
    if (WSALookupServiceBeginW(&q, LUP_FLUSHCACHE | LUP_RETURN_ADDR, &h)) {
        int e = WSAGetLastError();
        return e == WSASERVICE_NOT_FOUND || e == WSA_E_NO_MORE ? -1 : 0;
    }
    r = WSALookupServiceNextW(h, LUP_RETURN_ADDR, &len, &res.q) == 0 ? 1 : -1;
    if (r < 0) {
        int e = WSAGetLastError();
        if (e != WSA_E_NO_MORE && e != WSAENOMORE && e != WSASERVICE_NOT_FOUND) r = 0;
    }
    WSALookupServiceEnd(h);
    return r;
}

/* One device lookup: flush = a real inquiry (some seconds), else what Windows knows. */
static void lookup(LONG gen, Dev *devs, int *ndev, int flush, int round) {
    WSAQUERYSETW q;
    HANDLE h;
    BTH_QUERY_DEVICE qd;
    BLOB blob;
    union { WSAQUERYSETW q; char raw[4096]; } res;
    memset(&q, 0, sizeof q);
    q.dwSize = sizeof q;
    q.dwNameSpace = NS_BTH;
    if (flush) {
        memset(&qd, 0, sizeof qd);
        qd.length = 6;                      /* x 1.28 s */
        blob.cbSize = sizeof qd;
        blob.pBlobData = (BYTE *)&qd;
        q.lpBlob = &blob;
    }
    if (WSALookupServiceBeginW(&q, LUP_CONTAINERS | LUP_RETURN_NAME | LUP_RETURN_ADDR | (flush ? LUP_FLUSHCACHE : 0), &h)) {
        Sleep(2000);                        /* (no radio, or it went: try again later) */
        return;
    }
    for (;;) {
        DWORD len = sizeof res;
        SOCKADDR_BTH *sa;
        Dev *d;
        if (scan_gen != gen) break;
        if (WSALookupServiceNextW(h, LUP_RETURN_NAME | LUP_RETURN_ADDR, &len, &res.q)) break;
        if (!res.q.lpcsaBuffer || !res.q.lpcsaBuffer->RemoteAddr.lpSockaddr) continue;
        sa = (SOCKADDR_BTH *)res.q.lpcsaBuffer->RemoteAddr.lpSockaddr;
        d = dev_get(devs, ndev, sa->btAddr);
        if (!d) continue;
        if (res.q.lpszServiceInstanceName && res.q.lpszServiceInstanceName[0])
            utf8_of(res.q.lpszServiceInstanceName, d->name, sizeof d->name);
        if (flush) d->seen = round;
    }
    WSALookupServiceEnd(h);
}

static DWORD WINAPI scanner(LPVOID arg) {
    LONG gen = (LONG)(intptr_t)arg;
    Dev *devs = (Dev *)calloc(MAXDEV, sizeof(Dev));     /* (each scan thread its own) */
    int ndev = 0, round, i;
    if (!devs) return 0;

    /* paired devices: reported at once, and never lost while scanning */
    {
        BLUETOOTH_DEVICE_SEARCH_PARAMS p;
        BLUETOOTH_DEVICE_INFO info;
        HBLUETOOTH_DEVICE_FIND f;
        memset(&p, 0, sizeof p);
        p.dwSize = sizeof p;
        p.fReturnAuthenticated = TRUE;
        memset(&info, 0, sizeof info);
        info.dwSize = sizeof info;
        f = BluetoothFindFirstDevice(&p, &info);
        if (f) {
            do {
                Dev *d = info.fAuthenticated ? dev_get(devs, &ndev, info.Address.ullLong) : NULL;
                if (d) {
                    d->paired = 1;
                    utf8_of(info.szName, d->name, sizeof d->name);
                    d->reported = 1;
                    report(gen, d, 1);
                }
                info.dwSize = sizeof info;
            } while (BluetoothFindNextDevice(f, &info));
            BluetoothFindDeviceClose(f);
        }
    }

    for (round = 1; scan_gen == gen && scanning; round++) {
        lookup(gen, devs, &ndev, 1, round);
        for (i = 0; i < ndev && scan_gen == gen; i++) {
            Dev *d = &devs[i];
            if (d->paired || d->seen != round) continue;
            if (!d->sdp || (d->sdp < 0 && round - d->sdp_round >= 3)) {
                d->sdp = sdp_offers(d->addr);
                d->sdp_round = round;
                if (!d->sdp) d->sdp = 2;            /* cannot tell: shown, not asked again */
            }
            if (d->sdp > 0 && !d->reported) { d->reported = 1; report(gen, d, 1); }
            if (d->sdp < 0 && d->reported) { d->reported = 0; report(gen, d, 0); }
        }
        for (i = 0; i < ndev; i++) {
            Dev *d = &devs[i];
            if (d->paired || round - d->seen < 2) continue;
            if (d->reported) report(gen, d, 0);
            devs[i--] = devs[--ndev];               /* forgotten: asked again when it comes back */
        }
    }
    free(devs);
    return 0;
}

static void do_scan(void) {
    HANDLE t;
    LONG gen;
    if (scanning) return;
    gen = InterlockedIncrement(&scan_gen);
    InterlockedExchange(&scanning, 1);
    t = CreateThread(NULL, 0, scanner, (LPVOID)(intptr_t)gen, 0, NULL);
    if (t) CloseHandle(t);
}

static void do_scanstop(void) {
    InterlockedExchange(&scanning, 0);
    InterlockedIncrement(&scan_gen);
}

/* ---- connecting ---- */

typedef struct { long id; BTH_ADDR addr; } ConnectReq;

static DWORD WINAPI connector(LPVOID arg) {
    ConnectReq r = *(ConnectReq *)arg;
    SOCKADDR_BTH sa;
    SOCKET s;
    char j[200];
    uint32_t id;
    free(arg);
    s = socket(AF_BTH, SOCK_STREAM, BTHPROTO_RFCOMM);
    if (s == INVALID_SOCKET) goto fail;
    memset(&sa, 0, sizeof sa);
    sa.addressFamily = AF_BTH;
    sa.btAddr = r.addr;
    sa.serviceClassId = svc_guid;           /* port 0: Windows looks the channel up over SDP */
    sa.port = 0;
    if (connect(s, (struct sockaddr *)&sa, sizeof sa)) { closesocket(s); goto fail; }
    id = conn_add(s);
    if (!id) {
        closesocket(s);
        snprintf(j, sizeof j, "{\"id\":%ld,\"error\":\"too many connections\"}", r.id);
        out_text(107, j);
        return 0;
    }
    snprintf(j, sizeof j, "{\"id\":%ld,\"conn\":%lu}", r.id, (unsigned long)id);
    out_text(107, j);
    start_reader(id);
    return 0;
fail:
    snprintf(j, sizeof j, "{\"id\":%ld,\"error\":\"%s\"}", r.id, wsa_why(WSAGetLastError()));
    out_text(107, j);
    return 0;
}

static void do_connect(const char *json) {
    char target[32], j[120];
    ConnectReq *r = (ConnectReq *)malloc(sizeof *r);
    HANDLE t;
    r->id = json_int(json, "id");
    if (!json_str(json, "target", target, sizeof target) || !addr_parse(target, &r->addr)) {
        snprintf(j, sizeof j, "{\"id\":%ld,\"error\":\"bad target\"}", r->id);
        out_text(107, j);
        free(r);
        return;
    }
    t = CreateThread(NULL, 0, connector, r, 0, NULL);
    if (t) CloseHandle(t);
    else free(r);
}

/* ---- stdin ---- */

static int read_all(HANDLE h, void *p, DWORD n) {
    char *c = (char *)p;
    while (n) {
        DWORD got = 0;
        if (!ReadFile(h, c, n, &got, NULL) || !got) return 0;
        c += got;
        n -= got;
    }
    return 1;
}

int main(int argc, char **argv) {
    HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
    WSADATA wsa;
    static char *buf;
    out_h = GetStdHandle(STD_OUTPUT_HANDLE);
    InitializeCriticalSection(&out_lock);
    InitializeCriticalSection(&conn_lock);
    WSAStartup(MAKEWORD(2, 2), &wsa);
    if (argc > 1) guid_parse(argv[1], &svc_guid);
    if (argc > 2) MultiByteToWideChar(CP_UTF8, 0, argv[2], -1, svc_name, 128);

    for (;;) {
        uint32_t n;
        uint8_t type;
        if (!read_all(in, &n, 4) || n < 1 || n > (1u << 24)) break;
        buf = (char *)realloc(buf, n + 1);
        if (!buf || !read_all(in, buf, n)) break;
        buf[n] = 0;
        type = (uint8_t)buf[0];
        switch (type) {
        case 1: do_caps(); break;
        case 2: do_host(buf + 1); break;
        case 3: host_stop(); break;
        case 4: do_scan(); break;
        case 5: do_scanstop(); break;
        case 6: do_connect(buf + 1); break;
        case 7:
            if (n >= 5) {
                uint32_t id;
                SOCKET s;
                const char *p = buf + 5;
                int left = (int)(n - 5);
                memcpy(&id, buf + 1, 4);
                s = conn_sock(id);
                while (s != INVALID_SOCKET && left > 0) {
                    int w = send(s, p, left, 0);
                    if (w <= 0) break;              /* (its reader reports the close) */
                    p += w;
                    left -= w;
                }
            }
            break;
        case 8:
            if (n >= 5) {
                uint32_t id;
                SOCKET s;
                memcpy(&id, buf + 1, 4);
                s = conn_sock(id);
                if (s != INVALID_SOCKET) shutdown(s, SD_BOTH);
                conn_drop(id);
            }
            break;
        default: break;
        }
    }
    /* stdin ended: the app quit */
    do_scanstop();
    host_stop();
    ExitProcess(0);
    return 0;
}
