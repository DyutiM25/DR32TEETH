// Finds the visitor's IP address, for limits that must not be dodged.
//
// Visitors can send any header they like, so a header only counts if a platform
// we use overwrites it on every request:
//  1. Through the website: Netlify sets x-nf-client-connection-ip and signs the
//     request with API_PROXY_SECRET (see netlify.toml). No valid signature means
//     it didn't come through Netlify, and the header is ignored.
//  2. Straight to Render: Cloudflare sits in front and sets cf-connecting-ip.
// X-Forwarded-For is never used, because visitors can add entries to it.
import { isIP } from "node:net";
import jwt from "jsonwebtoken";

function cameThroughNetlify(req, secret) {
  if (!secret) return false;
  try {
    jwt.verify(req.headers["x-nf-sign"], secret, { algorithms: ["HS256"], issuer: "netlify" });
    return true;
  } catch {
    return false;
  }
}

export function clientIp(req, env = process.env) {
  const connection = { ip: req.socket.remoteAddress, via: "connection" };
  let found = connection;
  if (cameThroughNetlify(req, env.API_PROXY_SECRET)) {
    found = { ip: req.headers["x-nf-client-connection-ip"], via: "netlify" };
  } else if (env.RENDER === "true") {
    found = { ip: req.headers["cf-connecting-ip"], via: "render" };
  }
  return isIP(found.ip ?? "") ? found : connection;
}

// The key to count by. One IPv6 connection owns a whole /64 block of addresses,
// so the block counts as one visitor.
export function ipBucket(ip) {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;

  const [head, tail] = ip.split("::").map((part) => (part ? part.split(":") : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
