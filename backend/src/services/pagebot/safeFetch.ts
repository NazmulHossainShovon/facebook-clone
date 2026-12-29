/**
 * Downloads a file from a URL someone else gave us (a product photo link typed by a shop owner,
 * a customer's Messenger file) without letting that URL reach our own network.
 *
 * Without this, a shop owner could save "http://169.254.169.254/..." or "http://localhost:6379"
 * as a product photo and make the backend fetch it (SSRF: server-side request forgery).
 *
 * How it blocks that:
 * - only http and https links;
 * - a link that names a private address directly (127.0.0.1, 10.x, [::1], ...) is refused;
 * - a host name is looked up, and refused if it points at a private address. The check sits in
 *   the connection itself, so a redirect or a name that changes its answer can't slip past it;
 * - at most 3 redirects, each checked the same way.
 *
 * Our own sites are trusted: the dashboard (FRONTEND_URL, which serves the demo shop's photos) and
 * our own storage (signed links to stored customer files). In dev both are on localhost.
 */
import axios, { AxiosRequestConfig, AxiosResponse } from "axios";
import dns, { LookupAddress } from "dns";
import http from "http";
import https from "https";
import net from "net";
import { storageBaseUrls } from "../s3Service";

// Two lists: Node checks an IPv4 address against IPv6 rules too (as ::ffff:a.b.c.d), so one list with
// an IPv6 rule like 64:ff9b::/96 would wrongly block public IPv4 addresses. An IPv4-mapped IPv6
// address (::ffff:127.0.0.1) is still checked against the IPv4 list by Node.
const blockedV4 = new net.BlockList();
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 3], // multicast and reserved, up to 255.255.255.255
] as const) {
  blockedV4.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64: can map to any IPv4, private ones included
  ["fc00::", 7], // private (unique local)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

/** True for an address on the public internet; false for private, local and reserved ones. */
export function isPublicAddress(ip: string): boolean {
  const type = net.isIP(ip);
  if (!type) return false;
  if (type === 4) return !blockedV4.check(ip, "ipv4");
  return !blockedV4.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
}

/** Origins we trust as our own, read each time (tests and dev change FRONTEND_URL). */
function ownOrigins(): Set<string> {
  const urls = [process.env.FRONTEND_URL || "http://localhost:3000", ...(storageBaseUrls ?? [])];
  const origins = new Set<string>();
  for (const url of urls) {
    try {
      origins.add(new URL(url).origin);
    } catch {
      // not a URL: ignore
    }
  }
  return origins;
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

/**
 * Why a link may not be fetched, or null when it may be (the host name is still checked when the
 * connection is made). Used both before fetching and when a product photo link is saved.
 */
export function unsafeUrlReason(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return "not a valid link";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "only http and https links are allowed";
  if (ownOrigins().has(url.origin)) return null;
  const host = hostOf(url).toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "links to this computer are not allowed";
  if (net.isIP(host) && !isPublicAddress(host)) return "links to private network addresses are not allowed";
  return null;
}

/** dns.lookup that refuses names pointing at a private address. */
function publicOnlyLookup(hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void): void {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      const refused = Object.assign(new Error(`${hostname} points to a private network address`), { code: "EPRIVATEADDRESS" });
      return callback(refused);
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

const httpAgent = new http.Agent({ lookup: publicOnlyLookup } as http.AgentOptions);
const httpsAgent = new https.Agent({ lookup: publicOnlyLookup } as https.AgentOptions);

export const MAX_REDIRECTS = 3;

/** axios.get for a link from outside: refuses private addresses, also after a redirect. */
export async function safeGet<T = any>(link: string, config: AxiosRequestConfig = {}): Promise<AxiosResponse<T>> {
  const reason = unsafeUrlReason(link);
  if (reason) throw new Error(`refused to fetch the link: ${reason}`);
  if (ownOrigins().has(new URL(link).origin)) return axios.get<T>(link, config);
  return axios.get<T>(link, {
    ...config,
    httpAgent,
    httpsAgent,
    proxy: false, // a proxy would make the address check look at the proxy, not the real host
    maxRedirects: MAX_REDIRECTS,
    beforeRedirect: (options: Record<string, any>) => {
      const next = `${options.protocol}//${options.hostname?.includes(":") ? `[${options.hostname}]` : options.hostname}/`;
      // Our own origins are not trusted after a redirect: the agent's address check still applies
      const why = unsafeUrlReason(next);
      if (why) throw new Error(`refused to follow a redirect: ${why}`);
    },
  });
}
