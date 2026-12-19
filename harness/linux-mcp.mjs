import { lookup } from 'node:dns';
import { isIP } from 'node:net';
// Node's bundled fetch and npm Undici can use different dispatcher handler APIs.
import { Agent, fetch } from 'undici';
import { publicIPv4 } from './tool/network.mjs';

function endpoint(value) {
  const url = new URL(value);
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost') ||
      (isIP(host) && !publicIPv4(host))) throw Error('MCP_BAD_URL');
  return url;
}

// Validate the address used by the socket, even after a DNS change or an SSE reconnect.
const dispatcher = new Agent({ connect: {
  lookup(host, options, done) {
    lookup(host, { all: true, family: 4 }, (error, records) => {
      if (error || !records.length || records.some(r => !publicIPv4(r.address))) return done(Error('MCP_BAD_URL'));
      done(null, options.all ? records : records[0].address, 4);
    });
  },
} });

export const linuxMcpPolicy = {
  validate({ source }) {
    if (source.type !== 'remote' || source.headers) throw Error('MCP_BAD_SOURCE');
    endpoint(source.url);
  },
  validateTools(tools) {
    const names = new Set();
    for (const { name } of tools) {
      if (names.has(name) || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw Error('MCP_INVALID_TOOL');
      names.add(name);
    }
  },
  fetch(input, init = {}) {
    const url = endpoint(input.url ?? input);
    const timeout = AbortSignal.timeout(35000);
    return fetch(url, { ...init, dispatcher, redirect: 'error',
      signal: init.signal ? AbortSignal.any([timeout, init.signal]) : timeout });
  },
};
