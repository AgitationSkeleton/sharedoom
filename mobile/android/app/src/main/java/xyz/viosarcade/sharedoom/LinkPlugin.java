package xyz.viosarcade.sharedoom;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Parcelable;
import android.util.Base64;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

// Local play without the room server: LAN (TCP + a UDP beacon) and Bluetooth (RFCOMM), the
// Android side of docs/LINK.md (the page's side: src/online/native-link.js). The page runs the
// room itself and frames the bytes; here are only listening, finding hosts and byte streams.
//
//   caps()                      {lan, bt, btWhy?}
//   hostStart({kind, name})     listen (LAN: and broadcast the beacon once there is an advert)
//   hostAdvert({kind, advert})  LAN: the beacon's advert (sent at once); Bluetooth: kept only
//   hostStop({kind})            stop listening; the connections it accepted are closed
//   scanStart({kind}) / scanStop({kind})
//   connect({kind, target})     {ok, conn?, error?}
//   send({conn, data})          data: base64; written in order (one writer per connection)
//   close({conn})
//   events, on "event": found, lost, conn, data (base64), close, error
//
// Nothing here runs on the bridge's thread for long: sockets live on a thread pool. Everything is
// shut when the page (re)loads and when the activity goes.
//
// (MissingPermission: every Bluetooth call comes after withBluetooth() has the permissions, and
// a permission taken back meanwhile throws a SecurityException, which is caught.)
@SuppressLint("MissingPermission")
@CapacitorPlugin(
    name = "ShareLink",
    permissions = {
        // Android 12 and newer
        @Permission(alias = "bluetooth", strings = {
            Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE
        }),
        // Android 11 and older: discovery needs the location permission
        @Permission(alias = "btLocation", strings = { Manifest.permission.ACCESS_FINE_LOCATION })
    }
)
public class LinkPlugin extends Plugin {
    // The app's own (ShareQuake: 26271, SQLAN1, ...de001, ShareQuake)
    static final int LAN_PORT = 26261;
    static final String BEACON = "SDLAN1";
    static final UUID BT_UUID = UUID.fromString("5a1e0c0e-7e1a-4c31-9b3a-51a4ec0de002");
    static final String SERVICE_NAME = "ShareDoom";

    static final long BEACON_MS = 1500, LAN_LOST_MS = 6000;
    static final int LAN_CONNECT_MS = 5000, DISCOVERABLE_S = 300;
    static final int BT_LOST_CYCLES = 2;               // a found device unseen for this many discoveries: lost
    static final long BT_LOST_MS = 25000;              // ... and for at least this long

    private static final AtomicInteger nextConn = new AtomicInteger(1);   // unique for the app's life

    private ExecutorService pool;
    private ScheduledExecutorService timer;
    private final Map<Integer, Conn> conns = new ConcurrentHashMap<>();
    private final Object lock = new Object();          // the host and scan state below

    // LAN hosting
    private ServerSocket lanServer;
    private DatagramSocket beaconSock;
    private ScheduledFuture<?> beaconTask;
    private volatile String lanAdvert;
    // LAN scanning
    private DatagramSocket scanSock;
    private WifiManager.MulticastLock multicastLock;
    private ScheduledFuture<?> lanExpireTask;
    private final LinkBeacon.Table lanSeen = new LinkBeacon.Table();
    // Bluetooth hosting
    private BluetoothServerSocket btServer;
    private String btAdvert;
    // Bluetooth scanning
    private boolean btScanning;
    private BroadcastReceiver btReceiver;
    private ScheduledFuture<?> btTickTask;
    private final Map<String, BtSeen> btSeen = new HashMap<>();
    private final Map<String, Integer> btExcluded = new HashMap<>();     // address -> the cycle it was excluded in
    private int btCycle, btConnecting;
    private boolean btCancelled;                       // the discovery that just finished was cancelled by us

    private static final class BtSeen {
        boolean bonded;
        int cycle;
        long last;
    }

    private final class Conn {
        final int id;
        final String kind;
        final Closeable sock;
        final InputStream in;
        final OutputStream out;
        final boolean hosted;
        final ExecutorService writer = Executors.newSingleThreadExecutor();
        final AtomicBoolean closed = new AtomicBoolean();

        Conn(String kind, Closeable sock, InputStream in, OutputStream out, boolean hosted) {
            this.id = nextConn.getAndIncrement();
            this.kind = kind;
            this.sock = sock;
            this.in = in;
            this.out = out;
            this.hosted = hosted;
        }
    }

    @Override
    public void load() {
        pool = Executors.newCachedThreadPool();
        timer = Executors.newSingleThreadScheduledExecutor();
        // A reload (or any new page) starts with nothing open: the old page's rooms are gone.
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) { shutAll(); }
        });
    }

    @Override
    protected void handleOnDestroy() {
        shutAll();
        pool.shutdownNow();
        timer.shutdownNow();
    }

    // ---- the page's methods ----

    @PluginMethod
    public void caps(PluginCall call) {
        JSObject r = new JSObject();
        r.put("lan", true);
        String why = btUnavailable();
        r.put("bt", why == null);
        if (why != null) r.put("btWhy", why);
        call.resolve(r);
    }

    @PluginMethod
    public void hostStart(PluginCall call) {
        String kind = call.getString("kind", "");
        if ("lan".equals(kind)) run(call, () -> lanHostStart(call));
        else if ("bt".equals(kind)) withBluetooth(call, () -> btHostStart(call));
        else call.resolve(fail("Unknown kind."));
    }

    @PluginMethod
    public void hostAdvert(PluginCall call) {
        String kind = call.getString("kind", ""), advert = call.getString("advert", "");
        if ("lan".equals(kind)) {
            lanAdvert = advert;
            try { timer.execute(this::sendBeacon); } catch (RejectedExecutionException ignored) {}
        } else if ("bt".equals(kind)) {
            synchronized (lock) { btAdvert = advert; }
        }
        call.resolve(ok());
    }

    @PluginMethod
    public void hostStop(PluginCall call) {
        String kind = call.getString("kind", "");
        run(call, () -> {
            if ("lan".equals(kind)) lanHostStop();
            else if ("bt".equals(kind)) btHostStop();
            call.resolve(ok());
        });
    }

    @PluginMethod
    public void scanStart(PluginCall call) {
        String kind = call.getString("kind", "");
        if ("lan".equals(kind)) run(call, () -> lanScanStart(call));
        else if ("bt".equals(kind)) withBluetooth(call, () -> btScanStart(call));
        else call.resolve(fail("Unknown kind."));
    }

    @PluginMethod
    public void scanStop(PluginCall call) {
        String kind = call.getString("kind", "");
        run(call, () -> {
            if ("lan".equals(kind)) lanScanStop();
            else if ("bt".equals(kind)) btScanStop();
            call.resolve(ok());
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String kind = call.getString("kind", ""), target = call.getString("target", "");
        if ("lan".equals(kind)) run(call, () -> lanConnect(call, target));
        else if ("bt".equals(kind)) withBluetooth(call, () -> btConnect(call, target));
        else call.resolve(fail("Unknown kind."));
    }

    @PluginMethod
    public void send(PluginCall call) {
        Conn c = conns.get(call.getInt("conn", -1));
        String data = call.getString("data", "");
        if (c == null || c.closed.get()) { call.resolve(fail("No such connection.")); return; }
        byte[] bytes;
        try { bytes = Base64.decode(data, Base64.DEFAULT); }
        catch (IllegalArgumentException e) { call.resolve(fail("The data is not base64.")); return; }
        try {
            c.writer.execute(() -> {
                try { c.out.write(bytes); c.out.flush(); }
                catch (IOException e) { endConn(c, message(e)); }
            });
        } catch (RejectedExecutionException e) { call.resolve(fail("The connection is closed.")); return; }
        call.resolve(ok());
    }

    @PluginMethod
    public void close(PluginCall call) {
        Conn c = conns.get(call.getInt("conn", -1));
        if (c != null) run(call, () -> { endConn(c, null); call.resolve(ok()); });
        else call.resolve(ok());
    }

    // ---- connections ----

    // The page learns of a connection (the conn event, or connect's answer) before its first data.
    private void startReading(Conn c) {
        pool.execute(() -> {
            byte[] buf = new byte[65536];
            String err = null;
            try {
                int n;
                while ((n = c.in.read(buf)) >= 0) {
                    if (n == 0) continue;
                    JSObject e = event("data");
                    e.put("conn", c.id);
                    e.put("data", Base64.encodeToString(buf, 0, n, Base64.NO_WRAP));
                    emit(e);
                }
            } catch (IOException e) {
                err = message(e);
            }
            endConn(c, err);
        });
    }

    // Ends a connection once, whoever ends it (the page, the other side, an error), and says so.
    private void endConn(Conn c, String err) {
        if (!c.closed.compareAndSet(false, true)) return;
        conns.remove(c.id);
        c.writer.shutdownNow();
        closeQuietly(c.sock);
        JSObject e = event("close");
        e.put("conn", c.id);
        if (err != null) e.put("error", err);
        emit(e);
    }

    private void closeHosted(String kind) {
        for (Conn c : new ArrayList<>(conns.values())) if (c.hosted && c.kind.equals(kind)) endConn(c, null);
    }

    private void accepted(Conn c, String peer) {
        conns.put(c.id, c);
        JSObject e = event("conn");
        e.put("kind", c.kind);
        e.put("conn", c.id);
        e.put("peer", peer);
        emit(e);
        startReading(c);
    }

    private void connected(PluginCall call, Conn c) {
        conns.put(c.id, c);
        JSObject r = ok();
        r.put("conn", c.id);
        call.resolve(r);
        startReading(c);
    }

    private void shutAll() {
        lanHostStop();
        lanScanStop();
        btHostStop();
        btScanStop();
        for (Conn c : new ArrayList<>(conns.values())) endConn(c, null);
        lanAdvert = null;
        synchronized (lock) { btAdvert = null; }
    }

    // ---- LAN ----

    private void lanHostStart(PluginCall call) {
        synchronized (lock) {
            if (lanServer != null) { call.resolve(ok()); return; }
            ServerSocket ss = null;
            DatagramSocket ds = null;
            try {
                ss = new ServerSocket();
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress(0));          // any free port, every interface
                ds = new DatagramSocket();
                ds.setBroadcast(true);
            } catch (IOException e) {
                closeQuietly(ss);
                closeQuietly(ds);
                call.resolve(fail(message(e)));
                return;
            }
            lanServer = ss;
            beaconSock = ds;
            beaconTask = timer.scheduleWithFixedDelay(this::sendBeacon, 0, BEACON_MS, TimeUnit.MILLISECONDS);
            final ServerSocket server = ss;
            pool.execute(() -> acceptLan(server));
        }
        call.resolve(ok());
    }

    private void acceptLan(ServerSocket ss) {
        try {
            while (true) {
                Socket s = ss.accept();
                try {
                    s.setTcpNoDelay(true);
                    accepted(new Conn("lan", s, s.getInputStream(), s.getOutputStream(), true),
                        s.getInetAddress().getHostAddress());
                } catch (IOException e) {
                    closeQuietly(s);
                }
            }
        } catch (IOException e) {
            boolean ours;
            synchronized (lock) { ours = lanServer == ss; }
            if (ours) { lanHostStop(); emitError("lan", "LAN hosting stopped: " + message(e)); }
        }
    }

    // On the timer's one thread: every BEACON_MS and at once on hostAdvert.
    private void sendBeacon() {
        try {
            DatagramSocket ds;
            int port;
            synchronized (lock) {
                if (lanServer == null || beaconSock == null) return;
                ds = beaconSock;
                port = lanServer.getLocalPort();
            }
            String advert = lanAdvert;
            if (advert == null) return;
            byte[] b = LinkBeacon.format(BEACON, port, advert);
            for (InetAddress to : broadcastAddresses()) {
                try { ds.send(new DatagramPacket(b, b.length, to, LAN_PORT)); }
                catch (IOException ignored) {}            // (that network is down, or the socket closed)
            }
        } catch (Throwable ignored) {                     // (a throw would end the schedule)
        }
    }

    private static Set<InetAddress> broadcastAddresses() {
        Set<InetAddress> to = new LinkedHashSet<>();
        try { to.add(InetAddress.getByName("255.255.255.255")); } catch (IOException ignored) {}
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress b = ia.getBroadcast();
                    if (b instanceof Inet4Address) to.add(b);
                }
            }
        } catch (Exception ignored) {}
        return to;
    }

    private void lanHostStop() {
        synchronized (lock) {
            if (beaconTask != null) beaconTask.cancel(false);
            beaconTask = null;
            closeQuietly(lanServer);
            closeQuietly(beaconSock);
            lanServer = null;
            beaconSock = null;
            lanAdvert = null;                               // (no beacon until the page gives an advert)
        }
        closeHosted("lan");
    }

    private void lanScanStart(PluginCall call) {
        synchronized (lock) {
            if (scanSock != null) { call.resolve(ok()); return; }
            DatagramSocket ds = null;
            try {
                ds = new DatagramSocket(null);
                ds.setReuseAddress(true);                   // (another app on this device may scan too)
                ds.setBroadcast(true);
                ds.bind(new InetSocketAddress(LAN_PORT));
            } catch (IOException e) {
                closeQuietly(ds);
                call.resolve(fail(message(e)));
                return;
            }
            // Without it many devices drop broadcasts while the screen is on Wi-Fi power saving.
            try {
                WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    multicastLock = wm.createMulticastLock("ShareLink");
                    multicastLock.setReferenceCounted(false);
                    multicastLock.acquire();
                }
            } catch (RuntimeException ignored) {
                multicastLock = null;
            }
            scanSock = ds;
            lanSeen.clear();
            lanExpireTask = timer.scheduleWithFixedDelay(this::expireLan, 1000, 1000, TimeUnit.MILLISECONDS);
            final DatagramSocket sock = ds;
            pool.execute(() -> scanLan(sock));
        }
        call.resolve(ok());
    }

    private void scanLan(DatagramSocket ds) {
        byte[] buf = new byte[65536];
        try {
            while (true) {
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                ds.receive(p);
                LinkBeacon.Beacon b = LinkBeacon.parse(BEACON, p.getData(), p.getOffset(), p.getLength());
                if (b == null || p.getAddress() == null) continue;
                String host = p.getAddress().getHostAddress();
                String target = host + ":" + b.port;
                if (lanSeen.heard(target, b.advert, System.currentTimeMillis())) {
                    JSObject e = event("found");
                    e.put("kind", "lan");
                    e.put("target", target);
                    e.put("name", host);
                    e.put("advert", b.advert);
                    emit(e);
                }
            }
        } catch (IOException e) {
            boolean ours;
            synchronized (lock) { ours = scanSock == ds; }
            if (ours) { lanScanStop(); emitError("lan", "LAN search stopped: " + message(e)); }
        }
    }

    private void expireLan() {
        try {
            for (String target : lanSeen.expire(System.currentTimeMillis(), LAN_LOST_MS)) {
                JSObject e = event("lost");
                e.put("kind", "lan");
                e.put("target", target);
                emit(e);
            }
        } catch (Throwable ignored) {}
    }

    private void lanScanStop() {
        synchronized (lock) {
            if (lanExpireTask != null) lanExpireTask.cancel(false);
            lanExpireTask = null;
            closeQuietly(scanSock);
            scanSock = null;
            if (multicastLock != null) {
                try { multicastLock.release(); } catch (RuntimeException ignored) {}
                multicastLock = null;
            }
            lanSeen.clear();
        }
    }

    private void lanConnect(PluginCall call, String target) {
        int colon = target.lastIndexOf(':');
        int port = -1;
        try { if (colon > 0) port = Integer.parseInt(target.substring(colon + 1)); } catch (NumberFormatException ignored) {}
        if (port < 1 || port > 65535) { call.resolve(fail("Not a LAN address: " + target)); return; }
        String host = target.substring(0, colon);
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
        Socket s = new Socket();
        try {
            s.setTcpNoDelay(true);
            s.connect(new InetSocketAddress(host, port), LAN_CONNECT_MS);
            connected(call, new Conn("lan", s, s.getInputStream(), s.getOutputStream(), false));
        } catch (IOException e) {
            closeQuietly(s);
            call.resolve(fail(message(e)));
        }
    }

    // ---- Bluetooth ----

    private BluetoothAdapter adapter() {
        try {
            BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
            return bm != null ? bm.getAdapter() : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private String btUnavailable() {
        BluetoothAdapter a = adapter();
        if (a == null || !getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH))
            return "This device has no Bluetooth.";
        try { if (!a.isEnabled()) return "Bluetooth is off."; }
        catch (SecurityException e) { return "Bluetooth permission was refused."; }
        return null;
    }

    // What the call needs: Android 12+ the three Bluetooth permissions; older, discovery needs
    // location (the rest are install-time permissions there).
    private static String[] btPermissions(String method) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
            return new String[] { Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE };
        if ("scanStart".equals(method)) return new String[] { Manifest.permission.ACCESS_FINE_LOCATION };
        return new String[0];
    }

    private boolean granted(String[] perms) {
        for (String p : perms)
            if (ContextCompat.checkSelfPermission(getContext(), p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    private void withBluetooth(PluginCall call, Runnable then) {
        String why = btUnavailable();
        if (why != null && !why.startsWith("Bluetooth permission")) { call.resolve(fail(why)); return; }
        if (granted(btPermissions(call.getMethodName()))) { run(call, then); return; }
        requestPermissionForAlias(Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? "bluetooth" : "btLocation", call, "btPermissionAnswered");
    }

    @PermissionCallback
    private void btPermissionAnswered(PluginCall call) {
        if (!granted(btPermissions(call.getMethodName()))) { call.resolve(fail("Bluetooth permission was refused.")); return; }
        switch (call.getMethodName()) {
            case "hostStart": hostStart(call); break;
            case "scanStart": scanStart(call); break;
            case "connect": connect(call); break;
            default: call.resolve(fail("Unknown method."));
        }
    }

    private void btHostStart(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.resolve(fail("This device has no Bluetooth.")); return; }
        synchronized (lock) {
            if (btServer != null) { call.resolve(ok()); return; }
            try {
                btServer = a.listenUsingInsecureRfcommWithServiceRecord(SERVICE_NAME, BT_UUID);
            } catch (IOException | SecurityException e) {
                call.resolve(fail(message(e)));
                return;
            }
            final BluetoothServerSocket server = btServer;
            pool.execute(() -> acceptBt(server));
        }
        askDiscoverable(a);
        call.resolve(ok());
    }

    // Android asks the user (for DISCOVERABLE_S seconds); declined, the host still serves paired devices.
    private void askDiscoverable(BluetoothAdapter a) {
        try { if (a.getScanMode() == BluetoothAdapter.SCAN_MODE_CONNECTABLE_DISCOVERABLE) return; }
        catch (SecurityException ignored) {}
        Activity act = getActivity();
        if (act == null) return;
        act.runOnUiThread(() -> {
            try {
                Intent i = new Intent(BluetoothAdapter.ACTION_REQUEST_DISCOVERABLE);
                i.putExtra(BluetoothAdapter.EXTRA_DISCOVERABLE_DURATION, DISCOVERABLE_S);
                act.startActivity(i);
            } catch (RuntimeException ignored) {}
        });
    }

    private void acceptBt(BluetoothServerSocket ss) {
        try {
            while (true) {
                BluetoothSocket s = ss.accept();
                try {
                    accepted(new Conn("bt", s, s.getInputStream(), s.getOutputStream(), true), s.getRemoteDevice().getAddress());
                } catch (IOException e) {
                    closeQuietly(s);
                }
            }
        } catch (IOException e) {
            boolean ours;
            synchronized (lock) { ours = btServer == ss; }
            if (ours) { btHostStop(); emitError("bt", "Bluetooth hosting stopped: " + message(e)); }
        }
    }

    private void btHostStop() {
        synchronized (lock) {
            closeQuietly(btServer);
            btServer = null;
        }
        closeHosted("bt");
    }

    // Paired devices, then whatever discovery finds; discovery runs again each time it ends while
    // the search is on (not while a connection is being made: Android wants it off for that).
    private void btScanStart(PluginCall call) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.resolve(fail("This device has no Bluetooth.")); return; }
        synchronized (lock) {
            if (btScanning) { call.resolve(ok()); return; }
            btScanning = true;
            btSeen.clear();
            btExcluded.clear();
            btCycle = 0;
            btCancelled = false;
            IntentFilter f = new IntentFilter();
            f.addAction(BluetoothDevice.ACTION_FOUND);
            f.addAction(BluetoothDevice.ACTION_UUID);
            f.addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED);
            btReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) { onBtBroadcast(intent); }
            };
            try {
                ContextCompat.registerReceiver(getContext(), btReceiver, f, ContextCompat.RECEIVER_EXPORTED);
                Set<BluetoothDevice> bonded = a.getBondedDevices();
                if (bonded != null) for (BluetoothDevice d : bonded) {
                    if (!mayHost(d)) continue;
                    btSighted(d, null, true);
                    try { d.fetchUuidsWithSdp(); } catch (RuntimeException ignored) {}
                }
                btTickTask = timer.scheduleWithFixedDelay(this::btTick, 3000, 3000, TimeUnit.MILLISECONDS);
                startDiscoveryIfIdle(a);
            } catch (RuntimeException e) {
                btScanStopLocked();
                call.resolve(fail(message(e)));
                return;
            }
        }
        call.resolve(ok());
    }

    private void onBtBroadcast(Intent intent) {
        String action = intent.getAction();
        try {
            synchronized (lock) {
                if (!btScanning) return;
                if (BluetoothDevice.ACTION_FOUND.equals(action)) {
                    BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                    if (d != null && mayHost(d)) btSighted(d, intent.getStringExtra(BluetoothDevice.EXTRA_NAME), false);
                } else if (BluetoothDevice.ACTION_UUID.equals(action)) {
                    BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                    Parcelable[] uuids = intent.getParcelableArrayExtra(BluetoothDevice.EXTRA_UUID);
                    if (d != null && uuids != null) btUuids(d, uuids);
                } else if (BluetoothAdapter.ACTION_DISCOVERY_FINISHED.equals(action)) {
                    if (btCancelled) btCancelled = false;
                    else btCycleEnded();
                    BluetoothAdapter a = adapter();
                    if (a != null) startDiscoveryIfIdle(a);
                }
            }
        } catch (RuntimeException ignored) {}            // (a permission taken back meanwhile)
    }

    // A device seen (paired, or found by discovery): found once, until lost or excluded.
    private void btSighted(BluetoothDevice d, String name, boolean bonded) {
        String addr = d.getAddress();
        if (btExcluded.containsKey(addr)) return;
        BtSeen s = btSeen.get(addr);
        boolean isNew = s == null;
        if (isNew) { s = new BtSeen(); btSeen.put(addr, s); }
        s.bonded |= bonded || d.getBondState() == BluetoothDevice.BOND_BONDED;
        s.cycle = btCycle;
        s.last = System.currentTimeMillis();
        if (!isNew) return;
        String n = name;
        if (n == null || n.isEmpty()) { try { n = d.getName(); } catch (SecurityException ignored) {} }
        JSObject e = event("found");
        e.put("kind", "bt");
        e.put("target", addr);
        e.put("name", n != null && !n.isEmpty() ? n : addr);
        emit(e);
    }

    // A device's services, fresh from SDP: without ours it is left out (for a while: it may
    // start hosting later); with ours it is (again) a host.
    private void btUuids(BluetoothDevice d, Parcelable[] uuids) {
        boolean has = false;
        for (Parcelable p : uuids) {
            if (p instanceof android.os.ParcelUuid && LinkBeacon.uuidMatches(BT_UUID, ((android.os.ParcelUuid) p).getUuid())) has = true;
        }
        String addr = d.getAddress();
        if (has) {
            btExcluded.remove(addr);
            btSighted(d, null, d.getBondState() == BluetoothDevice.BOND_BONDED);
        } else {
            btExcluded.put(addr, btCycle);
            if (btSeen.remove(addr) != null) emitLost(addr);
        }
    }

    // A discovery ran to its end: devices unseen for a while are lost (paired ones stay), and
    // devices left out long enough are looked at again.
    private void btCycleEnded() {
        btCycle++;
        long now = System.currentTimeMillis();
        for (Iterator<Map.Entry<String, BtSeen>> it = btSeen.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, BtSeen> e = it.next();
            BtSeen s = e.getValue();
            if (!s.bonded && btCycle - s.cycle >= BT_LOST_CYCLES && now - s.last >= BT_LOST_MS) {
                it.remove();
                emitLost(e.getKey());
            }
        }
        BluetoothAdapter a = adapter();
        for (Iterator<Map.Entry<String, Integer>> it = btExcluded.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<String, Integer> e = it.next();
            if (btCycle - e.getValue() < BT_LOST_CYCLES) continue;
            it.remove();
            // A paired device is not found by discovery unless it is discoverable: ask it again.
            if (a != null) {
                try {
                    BluetoothDevice d = a.getRemoteDevice(e.getKey());
                    if (d.getBondState() == BluetoothDevice.BOND_BONDED) {
                        btExcluded.put(e.getKey(), btCycle);     // (until its answer says otherwise)
                        d.fetchUuidsWithSdp();
                    }
                } catch (RuntimeException ignored) {}
            }
        }
    }

    // In case a discovery's end was missed, or starting one failed.
    private void btTick() {
        try {
            synchronized (lock) {
                BluetoothAdapter a = adapter();
                if (btScanning && a != null) startDiscoveryIfIdle(a);
            }
        } catch (Throwable ignored) {}
    }

    private void startDiscoveryIfIdle(BluetoothAdapter a) {
        if (!btScanning || btConnecting > 0) return;
        try { if (!a.isDiscovering()) a.startDiscovery(); } catch (SecurityException ignored) {}
    }

    // Leaves out what cannot host: Bluetooth LE-only devices, headsets and speakers, pads, mice,
    // watches and the like. Phones, tablets, computers and the unclassified may.
    private static boolean mayHost(BluetoothDevice d) {
        try { if (d.getType() == BluetoothDevice.DEVICE_TYPE_LE) return false; } catch (SecurityException ignored) {}
        BluetoothClass c = null;
        try { c = d.getBluetoothClass(); } catch (SecurityException ignored) {}
        if (c == null) return true;
        switch (c.getMajorDeviceClass()) {
            case BluetoothClass.Device.Major.AUDIO_VIDEO:
            case BluetoothClass.Device.Major.PERIPHERAL:
            case BluetoothClass.Device.Major.WEARABLE:
            case BluetoothClass.Device.Major.HEALTH:
            case BluetoothClass.Device.Major.TOY:
            case BluetoothClass.Device.Major.IMAGING:
                return false;
            default:
                return true;
        }
    }

    private void btScanStop() {
        synchronized (lock) { btScanStopLocked(); }
    }

    private void btScanStopLocked() {
        if (!btScanning) return;
        btScanning = false;
        if (btTickTask != null) btTickTask.cancel(false);
        btTickTask = null;
        if (btReceiver != null) {
            try { getContext().unregisterReceiver(btReceiver); } catch (RuntimeException ignored) {}
            btReceiver = null;
        }
        BluetoothAdapter a = adapter();
        try { if (a != null && a.isDiscovering()) a.cancelDiscovery(); } catch (SecurityException ignored) {}
        btSeen.clear();
        btExcluded.clear();
    }

    private void btConnect(PluginCall call, String target) {
        BluetoothAdapter a = adapter();
        if (a == null) { call.resolve(fail("This device has no Bluetooth.")); return; }
        if (!BluetoothAdapter.checkBluetoothAddress(target)) { call.resolve(fail("Not a Bluetooth address: " + target)); return; }
        synchronized (lock) {
            btConnecting++;
            try {
                if (a.isDiscovering()) { btCancelled = true; a.cancelDiscovery(); }   // (Android requires it)
            } catch (SecurityException ignored) {}
        }
        BluetoothSocket s = null;
        try {
            s = a.getRemoteDevice(target).createInsecureRfcommSocketToServiceRecord(BT_UUID);
            s.connect();
            connected(call, new Conn("bt", s, s.getInputStream(), s.getOutputStream(), false));
        } catch (IOException | RuntimeException e) {
            closeQuietly(s);
            call.resolve(fail(message(e)));
        } finally {
            synchronized (lock) {
                btConnecting--;
                startDiscoveryIfIdle(a);
            }
        }
    }

    // ---- small things ----

    private void run(PluginCall call, Runnable r) {
        try { pool.execute(r); }
        catch (RejectedExecutionException e) { call.resolve(fail("The app is closing.")); }
    }

    private static JSObject event(String type) {
        JSObject e = new JSObject();
        e.put("type", type);
        return e;
    }

    private void emit(JSObject e) {
        try { notifyListeners("event", e); } catch (RuntimeException ignored) {}
    }

    private void emitLost(String target) {
        JSObject e = event("lost");
        e.put("kind", "bt");
        e.put("target", target);
        emit(e);
    }

    private void emitError(String kind, String error) {
        JSObject e = event("error");
        e.put("kind", kind);
        e.put("error", error);
        emit(e);
    }

    private static JSObject ok() {
        JSObject r = new JSObject();
        r.put("ok", true);
        return r;
    }

    private static JSObject fail(String error) {
        JSObject r = new JSObject();
        r.put("ok", false);
        r.put("error", error);
        return r;
    }

    private static String message(Throwable e) {
        String m = e.getMessage();
        return m != null && !m.isEmpty() ? m : e.getClass().getSimpleName();
    }

    private static void closeQuietly(Closeable c) {
        if (c == null) return;
        try { c.close(); } catch (IOException | RuntimeException ignored) {}
    }
}
