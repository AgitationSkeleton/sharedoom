package xyz.viosarcade.sharedoom;

import static org.junit.Assert.*;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;

import org.junit.Test;

// LinkBeacon.java: the LAN beacon's text, the hosts table, the Bluetooth UUID check.
public class LinkBeaconTest {
    private static LinkBeacon.Beacon parse(String s) {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        return LinkBeacon.parse(LinkPlugin.BEACON, b, 0, b.length);
    }

    @Test
    public void formatsAndParses() {
        String advert = "{\"name\":\"Vio's room \u00e9\",\"map\":\"e1m1\"}";
        byte[] b = LinkBeacon.format(LinkPlugin.BEACON, 40123, advert);
        assertEquals(LinkPlugin.BEACON + " 40123 " + advert, new String(b, StandardCharsets.UTF_8));
        LinkBeacon.Beacon p = LinkBeacon.parse(LinkPlugin.BEACON, b, 0, b.length);
        assertNotNull(p);
        assertEquals(40123, p.port);
        assertEquals(advert, p.advert);
    }

    @Test
    public void parsesWithinABuffer() {
        byte[] b = ("xx" + LinkPlugin.BEACON + " 9 {}yy").getBytes(StandardCharsets.UTF_8);
        LinkBeacon.Beacon p = LinkBeacon.parse(LinkPlugin.BEACON, b, 2, b.length - 4);
        assertNotNull(p);
        assertEquals(9, p.port);
        assertEquals("{}", p.advert);
    }

    @Test
    public void emptyAdvert() {
        assertEquals("", parse(LinkPlugin.BEACON + " 5000").advert);
        assertEquals("", parse(LinkPlugin.BEACON + " 5000 ").advert);
    }

    @Test
    public void advertKeepsSpaces() {
        assertEquals(" {} ", parse(LinkPlugin.BEACON + " 5000  {} ").advert);
    }

    @Test
    public void rejectsOthers() {
        assertNull(parse(""));
        assertNull(parse(LinkPlugin.BEACON));
        assertNull(parse(LinkPlugin.BEACON + " "));
        assertNull(parse(LinkPlugin.BEACON + "x 5000 {}"));
        assertNull(parse("XXLAN1 5000 {}"));
        assertNull(parse("SDLAN2 5000 {}"));
        assertNull(parse(LinkPlugin.BEACON + " 0 {}"));
        assertNull(parse(LinkPlugin.BEACON + " 65536 {}"));
        assertNull(parse(LinkPlugin.BEACON + " 9999999 {}"));
        assertNull(parse(LinkPlugin.BEACON + " -5 {}"));
        assertNull(parse(LinkPlugin.BEACON + " 50a0 {}"));
        assertNull(parse(LinkPlugin.BEACON + "  5000 {}"));
        assertNotNull(parse(LinkPlugin.BEACON + " 65535 {}"));
    }

    @Test
    public void tableReportsNewAndChanged() {
        LinkBeacon.Table t = new LinkBeacon.Table();
        assertTrue(t.heard("10.0.0.2:5000", "{\"a\":1}", 0));
        assertFalse(t.heard("10.0.0.2:5000", "{\"a\":1}", 1000));
        assertTrue(t.heard("10.0.0.3:5000", "{\"a\":1}", 1000));
        assertTrue(t.heard("10.0.0.2:5000", "{\"a\":2}", 1500));
        assertFalse(t.heard("10.0.0.2:5000", "{\"a\":2}", 2000));
    }

    @Test
    public void tableExpiresSilentHosts() {
        LinkBeacon.Table t = new LinkBeacon.Table();
        t.heard("a:1", "{}", 0);
        t.heard("b:1", "{}", 0);
        t.heard("b:1", "{}", 4000);
        assertEquals(Collections.emptyList(), t.expire(5999, LinkPlugin.LAN_LOST_MS));
        assertEquals(Arrays.asList("a:1"), t.expire(6000, LinkPlugin.LAN_LOST_MS));
        assertEquals(Collections.emptyList(), t.expire(6000, LinkPlugin.LAN_LOST_MS));
        assertEquals(Arrays.asList("b:1"), t.expire(10000, LinkPlugin.LAN_LOST_MS));
        assertTrue(t.heard("a:1", "{}", 11000));        // (found again after it was lost)
    }

    @Test
    public void uuidEitherByteOrder() {
        UUID ours = LinkPlugin.BT_UUID;
        UUID rev = LinkBeacon.reversed(ours);
        assertEquals(UUID.fromString("02e00dec-a451-3a9b-314c-1a7e0e0c1e5a"), rev);
        assertTrue(LinkBeacon.uuidMatches(ours, ours));
        assertTrue(LinkBeacon.uuidMatches(ours, rev));
        assertFalse(LinkBeacon.uuidMatches(ours, UUID.fromString("00001101-0000-1000-8000-00805f9b34fb")));
        assertFalse(LinkBeacon.uuidMatches(ours, null));
        assertEquals(ours, LinkBeacon.reversed(rev));
    }
}
