import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { isYoutubeUrl } from './resourceContent.service';

export type LinkResult = { status: 'ok' | 'broken' | 'unknown'; reason: string };

const blocked = new net.BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) blocked.addSubnet(address, prefix, 'ipv6');

/** Anything that is not a normal public internet address. */
export const isPrivateAddress = (address: string): boolean => {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return isPrivateAddress(mapped);
  const family = net.isIP(address);
  if (!family || /^::ffff:/i.test(address)) return true;
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
};

class BlockedAddress extends Error {}
// The address is checked at connection time, so a name cannot be re-pointed
// at the server's own network between the check and the request.
const publicLookup = (hostname: string, options: any, callback: any) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses: any) => {
    if (error) return callback(error);
    if (addresses.some((item: any) => isPrivateAddress(item.address))) return callback(new BlockedAddress('Private address'));
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

const statusOf = (url: URL): Promise<{ status: number; location?: string }> => new Promise((resolve, reject) => {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) return reject(new BlockedAddress('Private address'));
  const request = (url.protocol === 'https:' ? https : http).get(url, {
    lookup: publicLookup, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LinkCheck/1.0)', Accept: '*/*' },
  }, (response) => {
    resolve({ status: response.statusCode ?? 0, location: response.headers.location });
    response.destroy();
  });
  request.setTimeout(8000, () => request.destroy(new Error('timeout')));
  request.on('error', reject);
});

export const checkLink = async (link: string): Promise<LinkResult> => {
  const youtube = isYoutubeUrl(link);
  try {
    // YouTube answers 200 even for removed videos; its oEmbed address does not.
    let url = new URL(youtube ? `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(link)}` : link);
    for (let hop = 0; hop < 6; hop++) {
      if (!['http:', 'https:'].includes(url.protocol)) return { status: 'broken', reason: 'Not a web link' };
      const { status, location } = await statusOf(url);
      if (status >= 300 && status < 400 && location) { url = new URL(location, url); continue; }
      if (status >= 200 && status < 300) return { status: 'ok', reason: '' };
      if (youtube && [400, 404].includes(status)) return { status: 'broken', reason: 'Video was removed or the link is wrong' };
      if (youtube && [401, 403].includes(status)) return { status: 'broken', reason: 'Video is private or cannot be played inside the app' };
      if ([404, 410].includes(status)) return { status: 'broken', reason: 'Page not found' };
      // Many sites refuse automated visits, so this is not proof of a broken link.
      return { status: 'unknown', reason: `The site answered with code ${status}; please open it to check` };
    }
    return { status: 'broken', reason: 'Too many redirects' };
  } catch (error: any) {
    if (error instanceof BlockedAddress) return { status: 'broken', reason: 'Not a public web address' };
    if (error?.code === 'ENOTFOUND') return { status: 'broken', reason: 'Website does not exist' };
    return { status: 'unknown', reason: 'The site did not answer; please open it to check' };
  }
};
