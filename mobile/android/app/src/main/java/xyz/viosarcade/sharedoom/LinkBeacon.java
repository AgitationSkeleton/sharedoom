package xyz.viosarcade.sharedoom;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.UUID;

// The parts of LinkPlugin.java that need no Android (and so have unit tests: app/src/test):
// the LAN beacon's text, the table of hosts heard (found again when an advert changes, lost after
// a silence) and the Bluetooth service UUID check. docs/LINK.md has the whole of it.
final class LinkBeacon {
    private LinkBeacon() {}

    // "<prefix> <tcp port> <advert>", UTF-8, the advert (JSON) last.
    static byte[] format(String prefix, int port, String advert) {
        return (prefix + " " + port + " " + (advert == null ? "" : advert)).getBytes(StandardCharsets.UTF_8);
    }

    static final class Beacon {
        final int port;
        final String advert;
        Beacon(int port, String advert) { this.port = port; this.advert = advert; }
    }

    // A beacon, or null for anything else (another app's, another version's, garbage).
    static Beacon parse(String prefix, byte[] buf, int off, int len) {
        String s = new String(buf, off, len, StandardCharsets.UTF_8);
        String head = prefix + " ";
        if (!s.startsWith(head)) return null;
        int i = head.length(), j = i;
        while (j < s.length() && j - i < 6 && s.charAt(j) >= '0' && s.charAt(j) <= '9') j++;
        if (j == i || (j < s.length() && s.charAt(j) != ' ')) return null;
        int port = Integer.parseInt(s.substring(i, j));
        if (port < 1 || port > 65535) return null;
        return new Beacon(port, j < s.length() ? s.substring(j + 1) : "");
    }

    // Some Android versions report SDP UUIDs with their 16 bytes reversed: either order matches.
    static boolean uuidMatches(UUID ours, UUID got) {
        return got != null && (got.equals(ours) || got.equals(reversed(ours)));
    }

    static UUID reversed(UUID u) {
        long hi = u.getMostSignificantBits(), lo = u.getLeastSignificantBits();
        return new UUID(Long.reverseBytes(lo), Long.reverseBytes(hi));
    }

    // The hosts heard: heard() says whether to report a target as found (new, or its advert
    // changed); expire() gives those not heard from for maxAge ms (lost) and forgets them.
    static final class Table {
        private static final class Entry { String advert; long last; }
        private final Map<String, Entry> seen = new HashMap<>();

        synchronized boolean heard(String target, String advert, long now) {
            Entry e = seen.get(target);
            if (e == null) {
                e = new Entry();
                seen.put(target, e);
                e.advert = advert;
                e.last = now;
                return true;
            }
            e.last = now;
            if (advert == null ? e.advert == null : advert.equals(e.advert)) return false;
            e.advert = advert;
            return true;
        }

        synchronized List<String> expire(long now, long maxAge) {
            List<String> lost = new ArrayList<>();
            for (Iterator<Map.Entry<String, Entry>> it = seen.entrySet().iterator(); it.hasNext(); ) {
                Map.Entry<String, Entry> e = it.next();
                if (now - e.getValue().last >= maxAge) { lost.add(e.getKey()); it.remove(); }
            }
            return lost;
        }

        synchronized void clear() { seen.clear(); }
    }
}
