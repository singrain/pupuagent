import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { randomBytes, createHash } from 'node:crypto';
import { CompactEncrypt, compactDecrypt, exportJWK, generateKeyPair, importJWK } from 'jose';

const port = 39432;
const group = '239.255.39.43';
export const path = '/collab/v1';
export const token = () => randomBytes(32).toString('base64url');
export const fingerprint = key => createHash('sha256').update(key).digest('hex').slice(0,10).toUpperCase();
export const validKey = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
export function check(ok) { if (!ok) throw Error('BOARD_INVALID'); }
export async function invitationKeys() {
  const pair = await generateKeyPair('ECDH-ES', { crv:'P-256', extractable:true });
  return { publicKey:await exportJWK(pair.publicKey), privateKey:await exportJWK(pair.privateKey) };
}
async function material(key) {
  if (validKey(key)) return Buffer.from(key,'base64url');
  check(key?.kty === 'EC' && key.crv === 'P-256');
  return importJWK(key,'ECDH-ES');
}
export async function seal(value,key) {
  return new CompactEncrypt(Buffer.from(JSON.stringify(value)))
    .setProtectedHeader({alg:validKey(key) ? 'dir' : 'ECDH-ES',enc:'A256GCM'}).encrypt(await material(key));
}
export async function open(box,key) {
  check(typeof box === 'string' && key);
  const {plaintext} = await compactDecrypt(box,await material(key),{
    keyManagementAlgorithms:[validKey(key) ? 'dir' : 'ECDH-ES'],contentEncryptionAlgorithms:['A256GCM'],
  });
  return JSON.parse(Buffer.from(plaintext).toString());
}

const privateIP = ip => isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
const interfaces = () => Object.values(networkInterfaces()).flat().filter(n=>!n.internal && privateIP(n.address));
const lan = ip => 'http://'+ip+':'+port;
export const cloud = url => typeof url === 'string' && /^https:\/\/[a-z0-9-]{1,63}\.trycloudflare\.com$/.test(url);
export function endpoints(list) {
  check(Array.isArray(list) && list.length <= 10);
  return [...new Set(list.filter(url=>{
    if (cloud(url)) return true;
    const ip = typeof url === 'string' && /^http:\/\/([\d.]+):39432$/.exec(url)?.[1];
    return !!ip && privateIP(ip) && lan(ip) === url;
  }))];
}
export const maxBody = 512 * 1024;
export async function exchange(base,packet) {
  check(endpoints([base]).length);
  const response = await fetch(base+path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(cloud(base)?10000:2200),
    headers:{'content-type':'application/json'},body:JSON.stringify(packet)});
  if (!response.ok) { await response.body?.cancel(); throw Error('BOARD_OFFLINE'); }
  const parts = [];
  let size = 0;
  for await (const part of response.body) { size += part.length; check(size <= maxBody); parts.push(part); }
  return JSON.parse(Buffer.concat(parts).toString());
}

// This listener has no browser, pairing, filesystem or chat routes.
export class BoardLAN {
  constructor(receive,discover) { this.receive=receive; this.discover=discover; }
  addresses() { return this.server?.listening ? interfaces().slice(0,8).map(n=>lan(n.address)) : []; }
  start() {
    if (this.server) return;
    const server = this.server = createServer({requestTimeout:8000,headersTimeout:5000},async(req,res)=>{
      try {
        check(privateIP(req.socket.remoteAddress) && req.method==='POST' && req.url===path && !req.headers.origin);
        check(req.headers['content-type']==='application/json' && Number(req.headers['content-length'])<=maxBody);
        const parts=[];
        for await (const part of req) parts.push(part);
        const answer = await this.receive(JSON.parse(Buffer.concat(parts).toString()),false);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(JSON.stringify(answer));
      } catch { res.writeHead(403); res.end(); }
    });
    server.maxConnections=24;
    server.on('error',()=>{ if(this.server===server) this.stop(); });
    server.listen(port,'0.0.0.0').unref();
    const udp = this.udp = createSocket({type:'udp4',reuseAddr:true});
    udp.on('error',()=>{ if(this.udp===udp) { this.udp=null; udp.close(); } });
    udp.on('message',(data,from)=>{
      if (data.length>1200 || !privateIP(from.address)) return;
      try { this.discover(JSON.parse(data.toString()),lan(from.address)).catch(()=>{}); } catch {}
    });
    udp.bind(port,()=>{
      if (this.udp!==udp) return;
      for (const n of interfaces()) {
        try { udp.addMembership(group,n.address); } catch {}
      }
      try { udp.setMulticastTTL(1); } catch {}
    }).unref();
  }
  announce(packet) {
    if (!this.udp) return;
    for (const n of interfaces()) {
      try {
        this.udp.setMulticastInterface(n.address);
        this.udp.send(JSON.stringify(packet),port,group);
      } catch {}
    }
  }
  stop() {
    this.server?.close(); this.server?.closeAllConnections(); this.server=null;
    this.udp?.close(); this.udp=null;
  }
}
