import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CACHE_MS = 30000;
let cached = { at: 0, value: null };
let cachedAgent = { url: '', agent: null };

/// Read the HTTP/HTTPS (or SOCKS) proxy from macOS `scutil --proxy` output.
/// `https://target/api` may be reached through the HTTP proxy with CONNECT; that is why
/// the proxy URL itself is `http://host:port` even when the target is HTTPS.
export function parseSystemProxy(output) {
  const values = {};
  for (const line of String(output || '').split('\n')) {
    const match = /^\s*([A-Za-z0-9_]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  const pick = (enabled, host, port, scheme) => {
    if (values[enabled] !== '1') return null;
    const name = values[host];
    const number = Number(values[port]);
    if (!name || !Number.isInteger(number) || number <= 0 || number > 65535) return null;
    return `${scheme}://${name.includes(':') ? `[${name}]` : name}:${number}`;
  };
  return pick('HTTPSEnable', 'HTTPSProxy', 'HTTPSPort', 'http')
    || pick('HTTPEnable', 'HTTPProxy', 'HTTPPort', 'http')
    || pick('SOCKSEnable', 'SOCKSProxy', 'SOCKSPort', 'socks5');
}

export async function systemProxy() {
  if (process.platform !== 'darwin') return null;
  const now = Date.now();
  if (now - cached.at < CACHE_MS) return cached.value;
  cached = { at: now, value: null };
  try {
    const { stdout } = await run('/usr/sbin/scutil', ['--proxy'], { timeout: 3000, maxBuffer: 16384 });
    cached.value = parseSystemProxy(stdout);
  } catch { /* Fall back to a direct connection. */ }
  return cached.value;
}

export function shouldUseProxy(url) {
  let target;
  try { target = new URL(String(url)); } catch { return false; }
  if (!/^https?:$/.test(target.protocol)) return false;
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host.endsWith('.local')) return false;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false;
  const private172 = /^172\.(\d+)\./.exec(host);
  if (private172 && Number(private172[1]) >= 16 && Number(private172[1]) <= 31) return false;
  return true;
}

async function agentFor(proxy) {
  if (cachedAgent.url === proxy && cachedAgent.agent) return cachedAgent.agent;
  const undici = await import('undici');
  const agent = proxy.startsWith('socks')
    ? new undici.Socks5ProxyAgent(proxy)
    : new undici.ProxyAgent(proxy);
  cachedAgent = { url: proxy, agent };
  return agent;
}

/// External hub requests must follow the user's macOS system proxy; Node fetch ignores
/// AppKit's system proxy settings, which makes a working browser pairing fail in the hub.
export async function fetchExternal(url, options = {}) {
  const proxy = shouldUseProxy(url) ? await systemProxy() : null;
  if (!proxy) return fetch(url, options);
  const agent = await agentFor(proxy);
  const { fetch: undiciFetch } = await import('undici');
  return undiciFetch(url, { ...options, dispatcher: agent });
}
