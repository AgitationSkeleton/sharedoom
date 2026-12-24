/*
 * bt-mac.m: the Bluetooth helper for the desktop app on macOS (docs/LINK.md).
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
 *   bt-mac <service uuid> <service name>     (link.js passes the app's)
 *
 * Bluetooth Classic RFCOMM with IOBluetooth:
 * - hosting: an SDP service record (service class = the app's UUID, L2CAP + RFCOMM, the
 *   channel macOS gives it) published with publishedServiceRecordWithDictionary, and
 *   registerForChannelOpenNotifications on its channel for joiners. No pairing is asked for.
 *   macOS is discoverable only while its Bluetooth settings are open (the page says so).
 * - scanning: paired devices at once, then IOBluetoothDeviceInquiry rounds; after each round
 *   the devices it found that have not been asked yet are asked over SDP, one at a time,
 *   whether they offer the service: no means left out (asked again every few rounds), a failed
 *   query means shown. A device missing from two rounds in a row (and not paired) is lost.
 * - connecting: an SDP query for the UUID gives the channel; openRFCOMMChannelAsync opens it.
 * - everything runs on the main thread's run loop (IOBluetooth calls back there); a second
 *   thread only reads stdin and hands each frame to the main queue.
 *
 * The app's Info.plist has NSBluetoothAlwaysUsageDescription (electron-builder.js): the helper
 * runs as the app's child, so macOS asks for Bluetooth on the app's behalf.
 *
 * Built by client/native/build.js: clang -fobjc-arc bt-mac.m -framework IOBluetooth
 * -framework Foundation (x86_64 + arm64).
 */

#import <Foundation/Foundation.h>
#import <IOBluetooth/IOBluetooth.h>
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <unistd.h>

/* ---- frames out (only the main thread writes) ---- */

static void write_all(const void *p, size_t n) {
    const char *c = p;
    while (n) {
        ssize_t w = write(1, c, n);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) exit(0);            /* link.js went away */
        c += w;
        n -= (size_t)w;
    }
}

static void out2(int type, const void *a, uint32_t na, const void *b, uint32_t nb) {
    uint32_t n = 1 + na + nb;
    uint8_t head[5] = { n & 255, (n >> 8) & 255, (n >> 16) & 255, n >> 24, (uint8_t)type };
    write_all(head, 5);
    if (na) write_all(a, na);
    if (nb) write_all(b, nb);
}

static void outJSON(int type, NSDictionary *obj) {
    NSData *d = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
    out2(type, d.bytes, (uint32_t)d.length, NULL, 0);
}

static void outConn(int type, uint32_t conn, const void *b, uint32_t nb) {
    uint8_t c[4] = { conn & 255, (conn >> 8) & 255, (conn >> 16) & 255, conn >> 24 };
    out2(type, c, 4, b, nb);
}

static void outConnText(int type, uint32_t conn, NSString *s) {
    const char *u = s.UTF8String ?: "";
    outConn(type, conn, u, (uint32_t)strlen(u));
}

static void outError(NSString *s) { outJSON(108, @{ @"error": s }); }

static void outLog(NSString *s) {
    const char *u = s.UTF8String ?: "";
    out2(109, u, (uint32_t)strlen(u), NULL, 0);
}

/* "aa-bb-cc-dd-ee-ff" (IOBluetooth) <-> "AA:BB:CC:DD:EE:FF" (link.js) */
static NSString *target(IOBluetoothDevice *d) {
    return [[d.addressString uppercaseString] stringByReplacingOccurrencesOfString:@"-" withString:@":"];
}

static IOBluetoothSDPUUID *parseUUID(NSString *s) {
    NSString *hex = [s stringByReplacingOccurrencesOfString:@"-" withString:@""];
    uint8_t b[16];
    if (hex.length != 32) return nil;
    for (int i = 0; i < 16; i++) {
        unsigned v = 0;
        if (![[NSScanner scannerWithString:[hex substringWithRange:NSMakeRange(i * 2, 2)]] scanHexInt:&v]) return nil;
        b[i] = (uint8_t)v;
    }
    return [IOBluetoothSDPUUID uuidWithBytes:b length:16];
}

static NSString *ioWhy(IOReturn r) {
    switch (r) {
    case kIOReturnTimeout: return @"timed out";
    case kIOReturnNotPermitted: case kIOReturnNotPrivileged: return @"Bluetooth was not allowed for the app (System Settings, Privacy, Bluetooth)";
    case kIOReturnNoDevice: return @"the device is out of reach";
    default: return [NSString stringWithFormat:@"Bluetooth error 0x%x", (unsigned)r];
    }
}

/* ---- the helper ---- */

@interface Dev : NSObject
@property IOBluetoothDevice *device;
@property BOOL paired, reported;
@property int seen, sdp, sdpRound;      /* sdp: 1 offers it, -1 does not, 2 cannot tell, 0 not asked */
@end
@implementation Dev
@end

@interface Helper : NSObject <IOBluetoothRFCOMMChannelDelegate, IOBluetoothDeviceInquiryDelegate>
@property IOBluetoothSDPUUID *uuid;
@property NSString *name;
@end

@implementation Helper {
    NSMutableDictionary<NSNumber *, IOBluetoothRFCOMMChannel *> *_conns;
    uint32_t _nextConn;
    IOBluetoothSDPServiceRecord *_record;
    IOBluetoothUserNotification *_openNote;
    /* scanning */
    BOOL _scanning;
    IOBluetoothDeviceInquiry *_inquiry;
    NSMutableDictionary<NSString *, Dev *> *_devs;
    NSMutableArray<Dev *> *_toAsk;
    Dev *_asking;
    int _round;
    /* connecting: address -> request ids; channel -> request id */
    NSMutableDictionary<NSString *, NSMutableArray<NSNumber *> *> *_sdpWaiting;
    NSMapTable<IOBluetoothRFCOMMChannel *, NSNumber *> *_opening;
}

- (instancetype)init {
    if ((self = [super init])) {
        _conns = [NSMutableDictionary new];
        _nextConn = 1;
        _devs = [NSMutableDictionary new];
        _toAsk = [NSMutableArray new];
        _sdpWaiting = [NSMutableDictionary new];
        _opening = [NSMapTable strongToStrongObjectsMapTable];
    }
    return self;
}

- (NSString *)why {
    IOBluetoothHostController *hc = [IOBluetoothHostController defaultController];
    if (!hc || !hc.addressAsString) return @"No Bluetooth adapter was found.";
    if (hc.powerState != kBluetoothHCIPowerStateON) return @"Bluetooth is turned off.";
    return nil;
}

- (void)caps {
    NSString *why = [self why];
    outJSON(101, why ? @{ @"bt": @NO, @"why": why } : @{ @"bt": @YES });
}

- (NSNumber *)connOf:(IOBluetoothRFCOMMChannel *)ch {
    for (NSNumber *k in _conns) if (_conns[k] == ch) return k;
    return nil;
}

- (uint32_t)addConn:(IOBluetoothRFCOMMChannel *)ch {
    uint32_t id = _nextConn++;
    _conns[@(id)] = ch;
    return id;
}

/* ---- hosting ---- */

- (void)host:(NSDictionary *)a {
    if (_record) return;
    if (a[@"uuid"]) self.uuid = parseUUID(a[@"uuid"]) ?: self.uuid;
    if (a[@"name"]) self.name = a[@"name"];
    NSString *why = [self why];
    if (why) { outError(why); return; }
    NSDictionary *rec = @{
        @"0001 - ServiceClassIDList": @[ self.uuid ],
        @"0004 - ProtocolDescriptorList": @[
            @[ [IOBluetoothSDPUUID uuid16:0x0100] ],                                  /* L2CAP */
            @[ [IOBluetoothSDPUUID uuid16:0x0003],                                    /* RFCOMM */
               @{ @"DataElementType": @1, @"DataElementSize": @1, @"DataElementValue": @10 } ],
        ],
        @"0005 - BrowseGroupList*": @[ [IOBluetoothSDPUUID uuid16:0x1002] ],          /* public */
        @"0100 - ServiceName*": self.name ?: @"Share",
    };
    _record = [IOBluetoothSDPServiceRecord publishedServiceRecordWithDictionary:rec];
    BluetoothRFCOMMChannelID ch = 0;
    if (!_record || [_record getRFCOMMChannelID:&ch] != kIOReturnSuccess) {
        [_record removeServiceRecord];
        _record = nil;
        outError(@"Could not publish the Bluetooth service.");
        return;
    }
    _openNote = [IOBluetoothRFCOMMChannel registerForChannelOpenNotifications:self
        selector:@selector(opened:channel:) withChannelID:ch
        direction:kIOBluetoothUserNotificationChannelDirectionIncoming];
    outLog([NSString stringWithFormat:@"hosting on RFCOMM channel %d", ch]);
}

- (void)opened:(IOBluetoothUserNotification *)note channel:(IOBluetoothRFCOMMChannel *)ch {
    if (!_record) { [ch closeChannel]; return; }
    [ch setDelegate:self];
    uint32_t id = [self addConn:ch];
    outConnText(104, id, target(ch.getDevice));
}

- (void)hostStop {
    [_openNote unregister];
    _openNote = nil;
    [_record removeServiceRecord];
    _record = nil;
}

/* ---- connections ---- */

- (void)rfcommChannelData:(IOBluetoothRFCOMMChannel *)ch data:(void *)p length:(size_t)n {
    NSNumber *id = [self connOf:ch];
    if (id) outConn(105, id.unsignedIntValue, p, (uint32_t)n);
}

- (void)rfcommChannelClosed:(IOBluetoothRFCOMMChannel *)ch {
    NSNumber *id = [self connOf:ch];
    if (id) {
        [_conns removeObjectForKey:id];
        outConn(106, id.unsignedIntValue, NULL, 0);
    }
    NSNumber *req = [_opening objectForKey:ch];
    if (req) {
        [_opening removeObjectForKey:ch];
        outJSON(107, @{ @"id": req, @"error": @"connection lost" });
    }
}

- (void)rfcommChannelOpenComplete:(IOBluetoothRFCOMMChannel *)ch status:(IOReturn)status {
    NSNumber *req = [_opening objectForKey:ch];
    if (!req) return;                   /* (an incoming one: told already) */
    [_opening removeObjectForKey:ch];
    if (status != kIOReturnSuccess) {
        outJSON(107, @{ @"id": req, @"error": ioWhy(status) });
        return;
    }
    outJSON(107, @{ @"id": req, @"conn": @([self addConn:ch]) });
}

- (void)send:(uint32_t)id bytes:(const uint8_t *)p length:(size_t)n {
    IOBluetoothRFCOMMChannel *ch = _conns[@(id)];
    if (!ch) return;
    size_t mtu = ch.getMTU ?: 127;
    while (n) {
        size_t k = n < mtu ? n : mtu;
        if ([ch writeSync:(void *)p length:(UInt16)k] != kIOReturnSuccess) break;    /* (closed: told by rfcommChannelClosed) */
        p += k;
        n -= k;
    }
}

- (void)close:(uint32_t)id {
    IOBluetoothRFCOMMChannel *ch = _conns[@(id)];
    if (!ch) return;
    [_conns removeObjectForKey:@(id)];
    [ch closeChannel];
}

/* ---- connecting ---- */

- (void)connect:(NSDictionary *)a {
    NSNumber *req = a[@"id"] ?: @(-1);
    NSString *t = a[@"target"];
    NSString *why = [self why];
    if (why) { outJSON(107, @{ @"id": req, @"error": why }); return; }
    IOBluetoothDevice *d = t.length == 17 ? [IOBluetoothDevice deviceWithAddressString:[t stringByReplacingOccurrencesOfString:@":" withString:@"-"]] : nil;
    if (!d) { outJSON(107, @{ @"id": req, @"error": @"bad target" }); return; }
    NSString *key = target(d);
    if (!_sdpWaiting[key]) _sdpWaiting[key] = [NSMutableArray new];
    [_sdpWaiting[key] addObject:req];
    if (_sdpWaiting[key].count > 1) return;             /* (a query for it is on its way) */
    IOReturn r = [d performSDPQuery:self uuids:@[ self.uuid ]];
    if (r != kIOReturnSuccess) {
        [_sdpWaiting removeObjectForKey:key];
        outJSON(107, @{ @"id": req, @"error": ioWhy(r) });
    }
}

- (void)sdpQueryComplete:(IOBluetoothDevice *)d status:(IOReturn)status {
    NSString *key = target(d);
    IOBluetoothSDPServiceRecord *rec = status == kIOReturnSuccess ? [d getServiceRecordForUUID:self.uuid] : nil;

    NSArray<NSNumber *> *reqs = _sdpWaiting[key];
    if (reqs) {
        [_sdpWaiting removeObjectForKey:key];
        for (NSNumber *req in reqs) {
            BluetoothRFCOMMChannelID ch = 0;
            if (!rec || [rec getRFCOMMChannelID:&ch] != kIOReturnSuccess) {
                outJSON(107, @{ @"id": req, @"error": status == kIOReturnSuccess ? @"the device is not hosting" : ioWhy(status) });
                continue;
            }
            IOBluetoothRFCOMMChannel *chan = nil;
            IOReturn r = [d openRFCOMMChannelAsync:&chan withChannelID:ch delegate:self];
            if (r != kIOReturnSuccess || !chan) outJSON(107, @{ @"id": req, @"error": ioWhy(r) });
            else [_opening setObject:req forKey:chan];
        }
    }

    if (_asking && [target(_asking.device) isEqualToString:key]) {
        Dev *v = _asking;
        _asking = nil;
        v.sdp = status != kIOReturnSuccess ? 2 : rec ? 1 : -1;
        v.sdpRound = _round;
        [self show:v];
        [self askNext];
    }
}

/* ---- scanning ---- */

- (void)report:(Dev *)v found:(BOOL)found {
    if (!_scanning) return;
    if (found) outJSON(102, @{ @"target": target(v.device), @"name": v.device.nameOrAddress ?: target(v.device) });
    else outJSON(103, @{ @"target": target(v.device) });
}

- (void)show:(Dev *)v {
    BOOL on = v.paired || v.sdp == 1 || v.sdp == 2;
    if (on && !v.reported) { v.reported = YES; [self report:v found:YES]; }
    else if (!on && v.reported) { v.reported = NO; [self report:v found:NO]; }
}

- (void)scan {
    if (_scanning) return;
    NSString *why = [self why];
    if (why) { outError(why); return; }
    _scanning = YES;
    _round = 0;
    [_devs removeAllObjects];
    for (IOBluetoothDevice *d in [IOBluetoothDevice pairedDevices]) {
        Dev *v = [Dev new];
        v.device = d;
        v.paired = YES;
        _devs[target(d)] = v;
        [self show:v];
    }
    [self nextRound];
}

- (void)nextRound {
    if (!_scanning) return;
    _round++;
    _inquiry = [IOBluetoothDeviceInquiry inquiryWithDelegate:self];
    _inquiry.inquiryLength = 8;
    _inquiry.updateNewDeviceNames = YES;
    IOReturn r = [_inquiry start];
    if (r != kIOReturnSuccess) {
        outError([NSString stringWithFormat:@"Bluetooth search failed (%@).", ioWhy(r)]);
        _scanning = NO;
    }
}

- (void)deviceInquiryDeviceFound:(IOBluetoothDeviceInquiry *)sender device:(IOBluetoothDevice *)d {
    if (sender != _inquiry) return;
    NSString *key = target(d);
    Dev *v = _devs[key];
    if (!v) { v = [Dev new]; v.device = d; _devs[key] = v; }
    v.seen = _round;
}

- (void)deviceInquiryDeviceNameUpdated:(IOBluetoothDeviceInquiry *)sender device:(IOBluetoothDevice *)d devicesRemaining:(uint32_t)remaining {
    Dev *v = _devs[target(d)];
    if (v.reported) [self report:v found:YES];
}

- (void)deviceInquiryComplete:(IOBluetoothDeviceInquiry *)sender error:(IOReturn)error aborted:(BOOL)aborted {
    if (sender != _inquiry || !_scanning) return;
    for (NSString *key in _devs.allKeys) {
        Dev *v = _devs[key];
        if (v.paired) continue;
        if (_round - v.seen >= 2) {
            if (v.reported) [self report:v found:NO];
            [_devs removeObjectForKey:key];
        } else if (v.seen == _round && (v.sdp == 0 || (v.sdp < 0 && _round - v.sdpRound >= 3))) {
            [_toAsk addObject:v];
        }
    }
    [self askNext];
}

/* SDP questions one at a time between rounds; then the next round */
- (void)askNext {
    if (_asking) return;
    while (_toAsk.count && _scanning) {
        Dev *v = _toAsk.firstObject;
        [_toAsk removeObjectAtIndex:0];
        if ([v.device performSDPQuery:self uuids:@[ self.uuid ]] == kIOReturnSuccess) { _asking = v; return; }
        v.sdp = 2;
        [self show:v];
    }
    [_toAsk removeAllObjects];
    if (_scanning) [self performSelector:@selector(nextRound) withObject:nil afterDelay:0.5];
}

- (void)scanStop {
    if (!_scanning) return;
    _scanning = NO;
    [_inquiry stop];
    _inquiry = nil;
    [_toAsk removeAllObjects];
    _asking = nil;
    [NSObject cancelPreviousPerformRequestsWithTarget:self selector:@selector(nextRound) object:nil];
}

/* ---- commands ---- */

- (void)command:(uint8_t)type payload:(NSData *)p {
    NSDictionary *json = nil;
    if (type == 2 || type == 6) {
        id o = [NSJSONSerialization JSONObjectWithData:p options:0 error:nil];
        json = [o isKindOfClass:[NSDictionary class]] ? o : @{};
    }
    const uint8_t *b = p.bytes;
    uint32_t conn = p.length >= 4 ? (b[0] | b[1] << 8 | b[2] << 16 | (uint32_t)b[3] << 24) : 0;
    switch (type) {
    case 1: [self caps]; break;
    case 2: [self host:json]; break;
    case 3: [self hostStop]; break;
    case 4: [self scan]; break;
    case 5: [self scanStop]; break;
    case 6: [self connect:json]; break;
    case 7: if (p.length >= 4) [self send:conn bytes:b + 4 length:p.length - 4]; break;
    case 8: if (p.length >= 4) [self close:conn]; break;
    default: break;
    }
}

- (void)quit {
    [self scanStop];
    [self hostStop];
    for (NSNumber *k in _conns.allKeys) [self close:k.unsignedIntValue];
    exit(0);
}

@end

static Helper *helper;

static int readAll(void *p, size_t n) {
    char *c = p;
    while (n) {
        ssize_t r = read(0, c, n);
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) return 0;
        c += r;
        n -= (size_t)r;
    }
    return 1;
}

static void *stdinThread(void *unused) {
    for (;;) {
        @autoreleasepool {
            uint8_t h[4];
            if (!readAll(h, 4)) break;
            uint32_t n = h[0] | h[1] << 8 | h[2] << 16 | (uint32_t)h[3] << 24;
            if (n < 1 || n > (1u << 24)) break;
            NSMutableData *d = [NSMutableData dataWithLength:n];
            if (!readAll(d.mutableBytes, n)) break;
            uint8_t type = ((uint8_t *)d.mutableBytes)[0];
            NSData *payload = [d subdataWithRange:NSMakeRange(1, n - 1)];
            dispatch_async(dispatch_get_main_queue(), ^{ [helper command:type payload:payload]; });
        }
    }
    /* stdin ended: the app quit */
    dispatch_async(dispatch_get_main_queue(), ^{ [helper quit]; });
    return NULL;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        helper = [Helper new];
        helper.uuid = parseUUID(argc > 1 ? @(argv[1]) : @"") ?: parseUUID(@"5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de002");
        helper.name = argc > 2 ? @(argv[2]) : @"Share";
        pthread_t t;
        pthread_create(&t, NULL, stdinThread, NULL);
        CFRunLoopRun();
    }
    return 0;
}
