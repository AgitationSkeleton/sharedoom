/*
 * bt-linux.c: the Bluetooth helper for the desktop app on Linux (docs/LINK.md).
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
 *   bt-linux <service uuid> <service name>     (link.js passes the app's)
 *
 * Bluetooth Classic RFCOMM through BlueZ, over D-Bus (libdbus-1; nothing else, so no
 * libbluetooth): BlueZ owns the sockets and hands us connected ones.
 * - hosting: org.bluez.ProfileManager1.RegisterProfile at /sharelink/server with the app's
 *   UUID, Role "server", an RFCOMM channel (the first free one from 21 up, checked by binding
 *   a socket to it) and no authentication or authorization asked for, so nobody has to pair.
 *   BlueZ writes the SDP record, listens, and calls our NewConnection(device, fd) for each
 *   joiner. The adapter is made discoverable while hosting (put back as it was afterwards).
 * - joining: a second profile at /sharelink/client (Role "client"); Device1.ConnectProfile(uuid)
 *   makes BlueZ look the channel up over SDP and connect, and it calls NewConnection on that
 *   path. ConnectProfile is called asynchronously: BlueZ waits for our NewConnection answer
 *   before it answers ConnectProfile, so a blocking call would deadlock.
 * - scanning: Adapter1.SetDiscoveryFilter(Transport bredr) + StartDiscovery; devices from
 *   ObjectManager (GetManagedObjects, then InterfacesAdded / InterfacesRemoved and
 *   PropertiesChanged). Reported: paired devices and devices seen in this discovery (an RSSI).
 *   Left out: a device whose services BlueZ has resolved over SDP (ServicesResolved) and that
 *   does not list our UUID, unless it is paired (a paired device's list can predate hosting).
 *   Lost: when BlueZ removes the device.
 * - one poll() loop over stdin, the D-Bus connection and every connection's socket.
 *
 * Built by client/native/build.js: gcc -O2 bt-linux.c $(pkg-config --cflags --libs dbus-1).
 */

#define _GNU_SOURCE
#include <dbus/dbus.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <unistd.h>

#define MAXCONN 32
#define MAXDEV 128
#define SERVER_PATH "/sharelink/server"
#define CLIENT_PATH "/sharelink/client"

/* RFCOMM socket address, as <bluetooth/rfcomm.h> has it (only to see which channel is free) */
#ifndef AF_BLUETOOTH
#define AF_BLUETOOTH 31
#endif
#define BTPROTO_RFCOMM 3
struct rc_addr { sa_family_t family; uint8_t bdaddr[6]; uint8_t channel; } __attribute__((packed));

static DBusConnection *bus;
static char adapter[160];               /* its object path, "" if none */
static char svc_uuid[64] = "";
static char svc_name[128] = "Share";

/* ---- frames out ---- */

static void write_all(int fd, const void *p, size_t n) {
    const char *c = p;
    while (n) {
        ssize_t w = write(fd, c, n);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) exit(0);            /* link.js went away */
        c += w;
        n -= (size_t)w;
    }
}

static void out2(int type, const void *a, uint32_t na, const void *b, uint32_t nb) {
    uint8_t head[5];
    uint32_t n = 1 + na + nb;
    head[0] = n & 255; head[1] = (n >> 8) & 255; head[2] = (n >> 16) & 255; head[3] = n >> 24;
    head[4] = (uint8_t)type;
    write_all(1, head, 5);
    if (na) write_all(1, a, na);
    if (nb) write_all(1, b, nb);
}

static void out_text(int type, const char *s) { out2(type, s, (uint32_t)strlen(s), NULL, 0); }

static void out_conn(int type, uint32_t conn, const void *b, uint32_t nb) {
    uint8_t c[4] = { conn & 255, (conn >> 8) & 255, (conn >> 16) & 255, conn >> 24 };
    out2(type, c, 4, b, nb);
}

static void json_esc(char *dst, size_t cap, const char *s) {
    size_t o = 0;
    for (; *s && o + 7 < cap; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') { dst[o++] = '\\'; dst[o++] = (char)c; }
        else if (c < 0x20) o += (size_t)sprintf(dst + o, "\\u%04x", c);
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

static void out_log(const char *msg) { out_text(109, msg); }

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

/* /org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF -> AA:BB:CC:DD:EE:FF */
static int addr_of_path(const char *path, char *out) {
    const char *p = strstr(path, "/dev_");
    int i;
    if (!p || strlen(p + 5) < 17) return 0;
    for (i = 0; i < 17; i++) out[i] = p[5 + i] == '_' ? ':' : p[5 + i];
    out[17] = 0;
    return 1;
}

/* ---- connections ---- */

static struct { uint32_t id; int fd; char addr[18]; } conns[MAXCONN];
static uint32_t next_conn = 1;

static uint32_t conn_add(int fd, const char *addr) {
    int i;
    for (i = 0; i < MAXCONN; i++) {
        if (!conns[i].id) {
            conns[i].id = next_conn++;
            conns[i].fd = fd;
            snprintf(conns[i].addr, sizeof conns[i].addr, "%s", addr);
            fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) & ~O_NONBLOCK);     /* sends block; reads poll */
            return conns[i].id;
        }
    }
    return 0;
}

static int conn_find(uint32_t id) {
    int i;
    for (i = 0; i < MAXCONN; i++) if (conns[i].id == id) return i;
    return -1;
}

static void conn_end(int i, const char *why, int tell) {
    uint32_t id = conns[i].id;
    close(conns[i].fd);
    conns[i].id = 0;
    if (tell) out_conn(106, id, why, (uint32_t)strlen(why));
}

/* ---- D-Bus helpers ---- */

static DBusMessage *call(const char *path, const char *iface, const char *method) {
    return dbus_message_new_method_call("org.bluez", path, iface, method);
}

/* send and wait (only for calls whose answer does not wait for ours); 0 ok, else errbuf says */
static int call_block(DBusMessage *m, DBusMessage **reply_out, char *errbuf, size_t cap) {
    DBusError e;
    DBusMessage *r;
    dbus_error_init(&e);
    r = dbus_connection_send_with_reply_and_block(bus, m, 10000, &e);
    dbus_message_unref(m);
    if (!r) {
        if (errbuf) snprintf(errbuf, cap, "%s", e.message ? e.message : "D-Bus error");
        dbus_error_free(&e);
        return -1;
    }
    if (reply_out) *reply_out = r;
    else dbus_message_unref(r);
    return 0;
}

static void dict_add(DBusMessageIter *dict, const char *key, int type, const void *val) {
    DBusMessageIter entry, var;
    char sig[2] = { (char)type, 0 };
    dbus_message_iter_open_container(dict, DBUS_TYPE_DICT_ENTRY, NULL, &entry);
    dbus_message_iter_append_basic(&entry, DBUS_TYPE_STRING, &key);
    dbus_message_iter_open_container(&entry, DBUS_TYPE_VARIANT, sig, &var);
    dbus_message_iter_append_basic(&var, type, val);
    dbus_message_iter_close_container(&entry, &var);
    dbus_message_iter_close_container(dict, &entry);
}

static int set_bool_prop(const char *path, const char *iface, const char *prop, int on) {
    DBusMessage *m = call(path, "org.freedesktop.DBus.Properties", "Set");
    DBusMessageIter it, var;
    dbus_bool_t v = on ? TRUE : FALSE;
    dbus_message_iter_init_append(m, &it);
    dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &iface);
    dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &prop);
    dbus_message_iter_open_container(&it, DBUS_TYPE_VARIANT, "b", &var);
    dbus_message_iter_append_basic(&var, DBUS_TYPE_BOOLEAN, &v);
    dbus_message_iter_close_container(&it, &var);
    return call_block(m, NULL, NULL, 0);
}

static int get_bool_prop(const char *path, const char *iface, const char *prop) {
    DBusMessage *m = call(path, "org.freedesktop.DBus.Properties", "Get"), *r = NULL;
    DBusMessageIter it, var;
    dbus_bool_t v = FALSE;
    dbus_message_append_args(m, DBUS_TYPE_STRING, &iface, DBUS_TYPE_STRING, &prop, DBUS_TYPE_INVALID);
    if (call_block(m, &r, NULL, 0)) return -1;
    if (dbus_message_iter_init(r, &it) && dbus_message_iter_get_arg_type(&it) == DBUS_TYPE_VARIANT) {
        dbus_message_iter_recurse(&it, &var);
        if (dbus_message_iter_get_arg_type(&var) == DBUS_TYPE_BOOLEAN) dbus_message_iter_get_basic(&var, &v);
    }
    dbus_message_unref(r);
    return v ? 1 : 0;
}

/* ---- devices (what BlueZ knows) ---- */

typedef struct {
    char path[160], addr[18], name[248];
    int paired, rssi, resolved, has_uuids, offers, random_addr, reported;
} Dev;

static Dev devs[MAXDEV];
static int ndev;
static int scanning;

static Dev *dev_get(const char *path, int make) {
    int i;
    for (i = 0; i < ndev; i++) if (!strcmp(devs[i].path, path)) return &devs[i];
    if (!make || ndev >= MAXDEV) return NULL;
    memset(&devs[ndev], 0, sizeof(Dev));
    snprintf(devs[ndev].path, sizeof devs[ndev].path, "%s", path);
    addr_of_path(path, devs[ndev].addr);
    return &devs[ndev++];
}

static int dev_shown(const Dev *d) {
    if (d->random_addr || !d->addr[0]) return 0;                    /* (Bluetooth LE) */
    if (adapter[0] && strncmp(d->path, adapter, strlen(adapter))) return 0;
    if (d->paired) return 1;
    if (!d->rssi) return 0;                                         /* not seen in this discovery */
    return !(d->resolved && d->has_uuids && !d->offers);
}

static void dev_report(Dev *d, int name_changed) {
    char j[700], n[600];
    int show = scanning && dev_shown(d);
    if (show && (!d->reported || name_changed)) {
        json_esc(n, sizeof n, d->name[0] ? d->name : d->addr);
        snprintf(j, sizeof j, "{\"target\":\"%s\",\"name\":\"%s\"}", d->addr, n);
        out_text(102, j);
    } else if (!show && d->reported && scanning) {
        snprintf(j, sizeof j, "{\"target\":\"%s\"}", d->addr);
        out_text(103, j);
    }
    d->reported = show;
}

/* a Device1 property dict (a{sv}) into d; 1 if the name changed */
static int dev_props(Dev *d, DBusMessageIter *dict) {
    int name_changed = 0;
    while (dbus_message_iter_get_arg_type(dict) == DBUS_TYPE_DICT_ENTRY) {
        DBusMessageIter entry, var;
        const char *key;
        int t;
        dbus_message_iter_recurse(dict, &entry);
        dbus_message_iter_get_basic(&entry, &key);
        dbus_message_iter_next(&entry);
        dbus_message_iter_recurse(&entry, &var);
        t = dbus_message_iter_get_arg_type(&var);
        if ((!strcmp(key, "Alias") || !strcmp(key, "Name")) && t == DBUS_TYPE_STRING) {
            const char *s;
            dbus_message_iter_get_basic(&var, &s);
            /* (the Name, when there is one, wins over the Alias BlueZ makes up from the address) */
            if (!strcmp(key, "Name") || !d->name[0]) {
                if (strcmp(d->name, s)) name_changed = 1;
                snprintf(d->name, sizeof d->name, "%s", s);
            }
        } else if (!strcmp(key, "Address") && t == DBUS_TYPE_STRING) {
            const char *s;
            dbus_message_iter_get_basic(&var, &s);
            snprintf(d->addr, sizeof d->addr, "%s", s);
        } else if (!strcmp(key, "AddressType") && t == DBUS_TYPE_STRING) {
            const char *s;
            dbus_message_iter_get_basic(&var, &s);
            d->random_addr = !strcmp(s, "random");
        } else if (!strcmp(key, "Paired") && t == DBUS_TYPE_BOOLEAN) {
            dbus_bool_t b;
            dbus_message_iter_get_basic(&var, &b);
            d->paired = !!b;
        } else if (!strcmp(key, "ServicesResolved") && t == DBUS_TYPE_BOOLEAN) {
            dbus_bool_t b;
            dbus_message_iter_get_basic(&var, &b);
            d->resolved = !!b;
        } else if (!strcmp(key, "RSSI")) {
            d->rssi = 1;
        } else if (!strcmp(key, "UUIDs") && t == DBUS_TYPE_ARRAY) {
            DBusMessageIter arr;
            d->has_uuids = 0;
            d->offers = 0;
            dbus_message_iter_recurse(&var, &arr);
            while (dbus_message_iter_get_arg_type(&arr) == DBUS_TYPE_STRING) {
                const char *u;
                dbus_message_iter_get_basic(&arr, &u);
                d->has_uuids = 1;
                if (!strcasecmp(u, svc_uuid)) d->offers = 1;
                dbus_message_iter_next(&arr);
            }
        }
        dbus_message_iter_next(dict);
    }
    return name_changed;
}

/* one object's interfaces (a{sa{sv}}) */
static void object_ifaces(const char *path, DBusMessageIter *ifaces, int report) {
    while (dbus_message_iter_get_arg_type(ifaces) == DBUS_TYPE_DICT_ENTRY) {
        DBusMessageIter entry, props;
        const char *iface;
        dbus_message_iter_recurse(ifaces, &entry);
        dbus_message_iter_get_basic(&entry, &iface);
        dbus_message_iter_next(&entry);
        dbus_message_iter_recurse(&entry, &props);
        if (!strcmp(iface, "org.bluez.Adapter1") && !adapter[0]) {
            snprintf(adapter, sizeof adapter, "%s", path);
        } else if (!strcmp(iface, "org.bluez.Device1")) {
            Dev *d = dev_get(path, 1);
            if (d) {
                int nc = dev_props(d, &props);
                if (report) dev_report(d, nc);
            }
        }
        dbus_message_iter_next(ifaces);
    }
}

/* GetManagedObjects: finds the adapter and every device BlueZ knows. 0 ok. */
static int refresh(char *why, size_t cap) {
    DBusMessage *r = NULL;
    DBusMessageIter it, objs;
    adapter[0] = 0;
    if (call_block(call("/", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects"), &r, why, cap)) return -1;
    if (dbus_message_iter_init(r, &it) && dbus_message_iter_get_arg_type(&it) == DBUS_TYPE_ARRAY) {
        dbus_message_iter_recurse(&it, &objs);
        while (dbus_message_iter_get_arg_type(&objs) == DBUS_TYPE_DICT_ENTRY) {
            DBusMessageIter entry, ifaces;
            const char *path;
            dbus_message_iter_recurse(&objs, &entry);
            dbus_message_iter_get_basic(&entry, &path);
            dbus_message_iter_next(&entry);
            dbus_message_iter_recurse(&entry, &ifaces);
            object_ifaces(path, &ifaces, 0);
            dbus_message_iter_next(&objs);
        }
    }
    dbus_message_unref(r);
    return 0;
}

/* ---- caps ---- */

static const char *bt_why(void) {
    char e[256];
    if (!bus) return "Bluetooth is not available (no D-Bus system bus).";
    if (refresh(e, sizeof e)) return "Bluetooth is not available (BlueZ is not running).";
    if (!adapter[0]) return "No Bluetooth adapter was found.";
    if (get_bool_prop(adapter, "org.bluez.Adapter1", "Powered") == 0) return "Bluetooth is turned off.";
    return NULL;
}

static void do_caps(void) {
    const char *why = bt_why();
    char e[300], j[400];
    if (!why) { out_text(101, "{\"bt\":true}"); return; }
    json_esc(e, sizeof e, why);
    snprintf(j, sizeof j, "{\"bt\":false,\"why\":\"%s\"}", e);
    out_text(101, j);
}

/* ---- profiles ---- */

static int server_up, client_up, made_discoverable;

/* the first free RFCOMM channel from 21 up (BlueZ listens on it for us) */
static uint16_t free_channel(void) {
    int ch;
    for (ch = 21; ch <= 30; ch++) {
        struct rc_addr a;
        int s = socket(AF_BLUETOOTH, SOCK_STREAM, BTPROTO_RFCOMM), ok;
        if (s < 0) return 22;           /* (cannot tell) */
        memset(&a, 0, sizeof a);
        a.family = AF_BLUETOOTH;
        a.channel = (uint8_t)ch;
        ok = bind(s, (struct sockaddr *)&a, sizeof a) == 0;
        close(s);
        if (ok) return (uint16_t)ch;
    }
    return 22;
}

static int register_profile(const char *path, int server, char *why, size_t cap) {
    DBusMessage *m = call("/org/bluez", "org.bluez.ProfileManager1", "RegisterProfile");
    DBusMessageIter it, dict;
    const char *role = server ? "server" : "client", *uuid = svc_uuid, *name = svc_name;
    dbus_bool_t no = FALSE;
    uint16_t ch;
    dbus_message_iter_init_append(m, &it);
    dbus_message_iter_append_basic(&it, DBUS_TYPE_OBJECT_PATH, &path);
    dbus_message_iter_append_basic(&it, DBUS_TYPE_STRING, &uuid);
    dbus_message_iter_open_container(&it, DBUS_TYPE_ARRAY, "{sv}", &dict);
    dict_add(&dict, "Name", DBUS_TYPE_STRING, &name);
    dict_add(&dict, "Role", DBUS_TYPE_STRING, &role);
    dict_add(&dict, "RequireAuthentication", DBUS_TYPE_BOOLEAN, &no);
    dict_add(&dict, "RequireAuthorization", DBUS_TYPE_BOOLEAN, &no);
    dict_add(&dict, "AutoConnect", DBUS_TYPE_BOOLEAN, &no);
    if (server) {
        ch = free_channel();
        dict_add(&dict, "Channel", DBUS_TYPE_UINT16, &ch);
    }
    dbus_message_iter_close_container(&it, &dict);
    return call_block(m, NULL, why, cap);
}

static void unregister_profile(const char *path) {
    DBusMessage *m = call("/org/bluez", "org.bluez.ProfileManager1", "UnregisterProfile");
    dbus_message_append_args(m, DBUS_TYPE_OBJECT_PATH, &path, DBUS_TYPE_INVALID);
    call_block(m, NULL, NULL, 0);
}

static void do_host(const char *json) {
    char e[300];
    const char *why;
    if (server_up) return;
    json_str(json, "uuid", svc_uuid, sizeof svc_uuid);
    json_str(json, "name", svc_name, sizeof svc_name);
    if ((why = bt_why())) { out_error(why); return; }
    if (register_profile(SERVER_PATH, 1, e, sizeof e)) { out_error(e); return; }
    server_up = 1;
    if (get_bool_prop(adapter, "org.bluez.Adapter1", "Discoverable") == 0 &&
        set_bool_prop(adapter, "org.bluez.Adapter1", "Discoverable", 1) == 0) made_discoverable = 1;
    out_log("hosting");
}

static void host_stop(void) {
    if (!server_up) return;
    server_up = 0;
    unregister_profile(SERVER_PATH);
    if (made_discoverable && adapter[0]) set_bool_prop(adapter, "org.bluez.Adapter1", "Discoverable", 0);
    made_discoverable = 0;
}

/* ---- scanning ---- */

static void do_scan(void) {
    char e[300];
    const char *why;
    DBusMessage *m;
    DBusMessageIter it, dict;
    const char *transport = "bredr";
    int i;
    if (scanning) return;
    if ((why = bt_why())) { out_error(why); return; }
    m = call(adapter, "org.bluez.Adapter1", "SetDiscoveryFilter");
    dbus_message_iter_init_append(m, &it);
    dbus_message_iter_open_container(&it, DBUS_TYPE_ARRAY, "{sv}", &dict);
    dict_add(&dict, "Transport", DBUS_TYPE_STRING, &transport);
    dbus_message_iter_close_container(&it, &dict);
    call_block(m, NULL, NULL, 0);                   /* (older BlueZ: no filter, no matter) */
    if (call_block(call(adapter, "org.bluez.Adapter1", "StartDiscovery"), NULL, e, sizeof e) &&
        !strstr(e, "progress")) {
        out_error(e);
        return;
    }
    scanning = 1;
    for (i = 0; i < ndev; i++) { devs[i].reported = 0; dev_report(&devs[i], 0); }
}

static void scan_stop(void) {
    if (!scanning) return;
    scanning = 0;
    if (adapter[0]) call_block(call(adapter, "org.bluez.Adapter1", "StopDiscovery"), NULL, NULL, 0);
}

/* ---- connecting ---- */

static struct { long id; char addr[18]; int waiting; } pend[16];

static void connect_done(long id, uint32_t conn, const char *error) {
    char j[400], e[300];
    if (error) {
        json_esc(e, sizeof e, error);
        snprintf(j, sizeof j, "{\"id\":%ld,\"error\":\"%s\"}", id, e);
    } else {
        snprintf(j, sizeof j, "{\"id\":%ld,\"conn\":%u}", id, conn);
    }
    out_text(107, j);
}

static void connect_reply(DBusPendingCall *pc, void *data) {
    int i = (int)(intptr_t)data;
    DBusMessage *r = dbus_pending_call_steal_reply(pc);
    if (r && dbus_message_get_type(r) == DBUS_MESSAGE_TYPE_ERROR && pend[i].waiting) {
        const char *msg = NULL;
        dbus_message_get_args(r, NULL, DBUS_TYPE_STRING, &msg, DBUS_TYPE_INVALID);
        pend[i].waiting = 0;
        connect_done(pend[i].id, 0, msg && msg[0] ? msg : dbus_message_get_error_name(r));
    }
    /* (a success answer comes after our NewConnection, which already answered link.js) */
    if (r) dbus_message_unref(r);
    dbus_pending_call_unref(pc);
}

static void do_connect(const char *json) {
    char target[32], path[200], e[300];
    long id = json_int(json, "id");
    const char *uuid = svc_uuid, *why;
    DBusMessage *m;
    DBusPendingCall *pc = NULL;
    int i, slot = -1;
    if (!json_str(json, "target", target, sizeof target) || strlen(target) != 17) { connect_done(id, 0, "bad target"); return; }
    if ((why = bt_why())) { connect_done(id, 0, why); return; }
    if (!client_up) {
        if (register_profile(CLIENT_PATH, 0, e, sizeof e)) { connect_done(id, 0, e); return; }
        client_up = 1;
    }
    for (i = 0; i < 16; i++) if (!pend[i].waiting) { slot = i; break; }
    if (slot < 0) { connect_done(id, 0, "too many connections at once"); return; }
    snprintf(path, sizeof path, "%s/dev_%s", adapter, target);
    for (i = 0; path[i]; i++) if (path[i] == ':') path[i] = '_';
    if (!dev_get(path, 0)) { connect_done(id, 0, "the device has not been found yet (scan first)"); return; }
    pend[slot].id = id;
    snprintf(pend[slot].addr, sizeof pend[slot].addr, "%s", target);
    pend[slot].waiting = 1;
    m = call(path, "org.bluez.Device1", "ConnectProfile");
    dbus_message_append_args(m, DBUS_TYPE_STRING, &uuid, DBUS_TYPE_INVALID);
    if (!dbus_connection_send_with_reply(bus, m, &pc, 60000) || !pc) {
        pend[slot].waiting = 0;
        connect_done(id, 0, "D-Bus error");
    } else {
        dbus_pending_call_set_notify(pc, connect_reply, (void *)(intptr_t)slot, NULL);
    }
    dbus_message_unref(m);
}

/* ---- our profile objects (BlueZ calls them) ---- */

static DBusHandlerResult profile_msg(DBusConnection *c, DBusMessage *m, void *data) {
    int server = data != NULL;
    DBusMessage *reply;
    (void)c;
    if (dbus_message_is_method_call(m, "org.bluez.Profile1", "NewConnection")) {
        const char *dev = NULL;
        int fd = -1, i;
        char addr[18] = "";
        uint32_t id = 0;
        dbus_message_get_args(m, NULL, DBUS_TYPE_OBJECT_PATH, &dev, DBUS_TYPE_UNIX_FD, &fd, DBUS_TYPE_INVALID);
        if (dev) addr_of_path(dev, addr);
        if (fd >= 0) {
            if (server && server_up) {
                if ((id = conn_add(fd, addr))) out_conn(104, id, addr, (uint32_t)strlen(addr));
            } else if (!server) {
                for (i = 0; i < 16; i++) {
                    if (pend[i].waiting && !strcasecmp(pend[i].addr, addr)) {
                        pend[i].waiting = 0;
                        id = conn_add(fd, addr);
                        connect_done(pend[i].id, id, id ? NULL : "too many connections");
                        break;
                    }
                }
            }
            if (!id) close(fd);
        }
        reply = dbus_message_new_method_return(m);
    } else if (dbus_message_is_method_call(m, "org.bluez.Profile1", "RequestDisconnection")) {
        const char *dev = NULL;
        char addr[18] = "";
        int i;
        dbus_message_get_args(m, NULL, DBUS_TYPE_OBJECT_PATH, &dev, DBUS_TYPE_INVALID);
        if (dev && addr_of_path(dev, addr))
            for (i = 0; i < MAXCONN; i++) if (conns[i].id && !strcasecmp(conns[i].addr, addr)) conn_end(i, "disconnected", 1);
        reply = dbus_message_new_method_return(m);
    } else if (dbus_message_is_method_call(m, "org.bluez.Profile1", "Release")) {
        if (server) server_up = 0; else client_up = 0;
        reply = dbus_message_new_method_return(m);
    } else {
        return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    }
    dbus_connection_send(bus, reply, NULL);
    dbus_message_unref(reply);
    return DBUS_HANDLER_RESULT_HANDLED;
}

/* ---- signals: devices coming, going and changing ---- */

static DBusHandlerResult signals(DBusConnection *c, DBusMessage *m, void *data) {
    DBusMessageIter it, sub;
    const char *path;
    (void)c; (void)data;
    if (dbus_message_is_signal(m, "org.freedesktop.DBus.ObjectManager", "InterfacesAdded")) {
        if (!dbus_message_iter_init(m, &it)) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
        dbus_message_iter_get_basic(&it, &path);
        dbus_message_iter_next(&it);
        dbus_message_iter_recurse(&it, &sub);
        object_ifaces(path, &sub, 1);
    } else if (dbus_message_is_signal(m, "org.freedesktop.DBus.ObjectManager", "InterfacesRemoved")) {
        Dev *d;
        if (!dbus_message_iter_init(m, &it)) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
        dbus_message_iter_get_basic(&it, &path);
        if ((d = dev_get(path, 0))) {
            char j[64];
            if (d->reported && scanning) {
                snprintf(j, sizeof j, "{\"target\":\"%s\"}", d->addr);
                out_text(103, j);
            }
            *d = devs[--ndev];
        } else if (!strcmp(path, adapter)) {
            adapter[0] = 0;
            if (scanning || server_up) out_error("The Bluetooth adapter went away.");
            scanning = server_up = 0;
        }
    } else if (dbus_message_is_signal(m, "org.freedesktop.DBus.Properties", "PropertiesChanged")) {
        const char *iface;
        Dev *d;
        path = dbus_message_get_path(m);
        if (!dbus_message_iter_init(m, &it)) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
        dbus_message_iter_get_basic(&it, &iface);
        if (strcmp(iface, "org.bluez.Device1") || !path || !(d = dev_get(path, 1))) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
        dbus_message_iter_next(&it);
        dbus_message_iter_recurse(&it, &sub);
        {
            int nc = dev_props(d, &sub);
            DBusMessageIter inv;
            /* invalidated: BlueZ drops RSSI when a device is no longer seen in a discovery */
            if (dbus_message_iter_next(&it) && dbus_message_iter_get_arg_type(&it) == DBUS_TYPE_ARRAY) {
                dbus_message_iter_recurse(&it, &inv);
                while (dbus_message_iter_get_arg_type(&inv) == DBUS_TYPE_STRING) {
                    const char *k;
                    dbus_message_iter_get_basic(&inv, &k);
                    if (!strcmp(k, "RSSI")) d->rssi = 0;
                    dbus_message_iter_next(&inv);
                }
            }
            dev_report(d, nc);
        }
    }
    return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
}

/* ---- stdin ---- */

static char *inbuf;
static size_t inlen, incap;

static void command(uint8_t type, const char *p, uint32_t n) {
    char *json;
    switch (type) {
    case 1: do_caps(); break;
    case 2: case 6:
        json = strndup(p, n);
        if (type == 2) do_host(json); else do_connect(json);
        free(json);
        break;
    case 3: host_stop(); break;
    case 4: do_scan(); break;
    case 5: scan_stop(); break;
    case 7:
        if (n >= 4) {
            uint32_t id = (uint8_t)p[0] | (uint8_t)p[1] << 8 | (uint8_t)p[2] << 16 | (uint32_t)(uint8_t)p[3] << 24;
            int i = conn_find(id);
            const char *d = p + 4;
            size_t left = n - 4;
            while (i >= 0 && left) {
                ssize_t w = write(conns[i].fd, d, left);
                if (w < 0 && errno == EINTR) continue;
                if (w <= 0) { conn_end(i, strerror(errno), 1); break; }
                d += w;
                left -= (size_t)w;
            }
        }
        break;
    case 8:
        if (n >= 4) {
            uint32_t id = (uint8_t)p[0] | (uint8_t)p[1] << 8 | (uint8_t)p[2] << 16 | (uint32_t)(uint8_t)p[3] << 24;
            int i = conn_find(id);
            if (i >= 0) conn_end(i, "", 0);
        }
        break;
    default: break;
    }
}

/* 0 when stdin ended */
static int read_stdin(void) {
    ssize_t r;
    size_t off = 0;
    if (incap - inlen < 65536) {
        incap = incap * 2 + 65536;
        inbuf = realloc(inbuf, incap);
        if (!inbuf) return 0;
    }
    r = read(0, inbuf + inlen, incap - inlen);
    if (r < 0 && errno == EINTR) return 1;
    if (r <= 0) return 0;
    inlen += (size_t)r;
    while (inlen - off >= 4) {
        const uint8_t *h = (const uint8_t *)inbuf + off;
        uint32_t n = h[0] | h[1] << 8 | h[2] << 16 | (uint32_t)h[3] << 24;
        if (n < 1 || n > (1u << 24)) return 0;
        if (inlen - off < 4 + (size_t)n) break;
        command(h[4], (const char *)h + 5, n - 1);
        off += 4 + n;
    }
    memmove(inbuf, inbuf + off, inlen - off);
    inlen -= off;
    return 1;
}

int main(int argc, char **argv) {
    static const DBusObjectPathVTable vt = { .message_function = profile_msg };
    DBusError e;
    signal(SIGPIPE, SIG_IGN);
    if (argc > 1) snprintf(svc_uuid, sizeof svc_uuid, "%s", argv[1]);
    if (argc > 2) snprintf(svc_name, sizeof svc_name, "%s", argv[2]);

    dbus_error_init(&e);
    bus = dbus_bus_get_private(DBUS_BUS_SYSTEM, &e);
    if (bus) {
        dbus_connection_set_exit_on_disconnect(bus, FALSE);
        dbus_connection_register_object_path(bus, SERVER_PATH, &vt, (void *)1);
        dbus_connection_register_object_path(bus, CLIENT_PATH, &vt, NULL);
        dbus_connection_add_filter(bus, signals, NULL, NULL);
        dbus_bus_add_match(bus, "type='signal',sender='org.bluez',interface='org.freedesktop.DBus.ObjectManager'", NULL);
        dbus_bus_add_match(bus, "type='signal',sender='org.bluez',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged'", NULL);
        refresh(NULL, 0);
    }
    dbus_error_free(&e);

    for (;;) {
        struct pollfd fds[2 + MAXCONN];
        int map[2 + MAXCONN], nf = 0, i;
        if (bus) {
            /* (messages that came during a blocking call wait in libdbus's queue, not the socket) */
            while (dbus_connection_get_dispatch_status(bus) == DBUS_DISPATCH_DATA_REMAINS) dbus_connection_dispatch(bus);
            dbus_connection_flush(bus);
            if (!dbus_connection_get_is_connected(bus)) {
                if (scanning || server_up) out_error("Lost the connection to BlueZ.");
                scanning = server_up = 0;
            }
        }
        fds[nf].fd = 0; fds[nf].events = POLLIN; map[nf++] = -1;
        if (bus) {
            int bfd = -1;
            dbus_connection_get_unix_fd(bus, &bfd);
            if (bfd >= 0) { fds[nf].fd = bfd; fds[nf].events = POLLIN; map[nf++] = -2; }
        }
        for (i = 0; i < MAXCONN; i++) if (conns[i].id) { fds[nf].fd = conns[i].fd; fds[nf].events = POLLIN; map[nf++] = i; }
        if (poll(fds, (nfds_t)nf, 1000) < 0) { if (errno == EINTR) continue; break; }
        for (i = 0; i < nf; i++) {
            if (!fds[i].revents) continue;
            if (map[i] == -1) {
                if (!read_stdin()) goto quit;
            } else if (map[i] == -2) {
                dbus_connection_read_write(bus, 0);
            } else {
                int c = map[i];
                char buf[32768];
                ssize_t r;
                if (!conns[c].id || conns[c].fd != fds[i].fd) continue;    /* (closed meanwhile) */
                r = read(conns[c].fd, buf, sizeof buf);
                if (r > 0) out_conn(105, conns[c].id, buf, (uint32_t)r);
                else if (r == 0 || errno != EINTR) conn_end(c, r == 0 ? "" : strerror(errno), 1);
            }
        }
    }
quit:
    /* stdin ended: the app quit */
    if (bus) {
        scan_stop();
        host_stop();
        if (client_up) unregister_profile(CLIENT_PATH);
    }
    return 0;
}
