package ru.navigator.dc;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;

final class DutyDiscovery {
    record Link(Inet4Address address, int mask, Inet4Address broadcast) {}

    private DutyDiscovery() {}

    static List<Link> links() {
        List<Link> links = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> available = NetworkInterface.getNetworkInterfaces();
            if (available == null) return links;
            for (NetworkInterface network : Collections.list(available)) {
                if (!network.isUp() || network.isLoopback()) continue;
                for (InterfaceAddress entry : network.getInterfaceAddresses()) {
                    Link link = linkFor(entry);
                    if (link != null) links.add(link);
                }
            }
        } catch (SocketException | SecurityException ignored) {
            // Interface addresses may disappear while a network is changing.
        }
        return links;
    }

    private static Link linkFor(InterfaceAddress entry) {
        if (!(entry.getAddress() instanceof Inet4Address address) || address.isLoopbackAddress()) return null;
        int prefix = entry.getNetworkPrefixLength();
        if (prefix <= 0 || prefix > 32) return null;
        int mask = -1 << (32 - prefix);
        Inet4Address broadcast = prefix < 31 ? fromInt(asInt(address) | ~mask) : null;
        return new Link(address, mask, broadcast);
    }

    static Inet4Address parseAddress(String text) {
        if (text == null || text.length() > 15) return null;
        String[] parts = text.split("\\.", -1);
        if (parts.length != 4) return null;
        int address = 0;
        for (String part : parts) {
            if (!part.matches("0|[1-9][0-9]{0,2}")) return null;
            int octet = Integer.parseInt(part);
            if (octet > 255) return null;
            address = (address << 8) | octet;
        }
        return fromInt(address);
    }

    static boolean onLink(InetAddress address, List<Link> links) {
        if (!(address instanceof Inet4Address ipv4)) return false;
        int remote = asInt(ipv4);
        return links.stream().anyMatch(link -> ((asInt(link.address()) ^ remote) & link.mask()) == 0);
    }

    static boolean permitted(InetAddress address, List<Link> links) {
        if (!(address instanceof Inet4Address ipv4)) return false;
        byte[] raw = ipv4.getAddress();
        int first = raw[0] & 255;
        if (first == 0 || first == 127 || first >= 224) return false;
        return isPrivateOrLinkLocal(first, raw[1] & 255) || onLink(ipv4, links);
    }

    private static boolean isPrivateOrLinkLocal(int first, int second) {
        return first == 10 || (first == 172 && second >= 16 && second <= 31) ||
            (first == 192 && second == 168) || (first == 169 && second == 254);
    }

    private static int asInt(Inet4Address address) {
        int number = 0;
        for (byte octet : address.getAddress()) number = (number << 8) | (octet & 255);
        return number;
    }

    private static Inet4Address fromInt(int number) {
        try {
            return (Inet4Address) InetAddress.getByAddress(new byte[] {
                (byte) (number >>> 24), (byte) (number >>> 16), (byte) (number >>> 8), (byte) number
            });
        } catch (UnknownHostException error) {
            throw new IllegalStateException(error);
        }
    }
}
