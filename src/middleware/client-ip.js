import { isIP } from 'node:net';
import { trustedProxyMatcher } from '../core/trusted-proxy.js';

// Cloudflare's published edge ranges (https://www.cloudflare.com/ips/).
export const CLOUDFLARE_CIDRS = Object.freeze([
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
]);

const fromCloudflare = trustedProxyMatcher(CLOUDFLARE_CIDRS);

// The reverse proxy reports its own peer, which is a Cloudflare edge shared by
// many shoppers. Rate limits and automatic blocks need the shopper's address.
// Cloudflare always overwrites CF-Connecting-IP, so it is believed only when the
// address established by the trusted proxy settings belongs to Cloudflare.
export function clientIp(request, _response, next) {
  if (fromCloudflare(request.ip)) {
    const visitor = String(request.get('cf-connecting-ip') || '').trim();
    if (isIP(visitor)) Object.defineProperty(request, 'ip', { value: visitor, configurable: true, enumerable: true });
  }
  next();
}
