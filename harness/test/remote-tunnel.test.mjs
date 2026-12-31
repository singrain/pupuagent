import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { RemoteBridge } from '../remote/remote.mjs';
import { TemporaryTunnel } from '../remote/remote-tunnel.mjs';

function fixture(t) {
  const processes = [], urls = [];
  const tunnel = new TemporaryTunnel(url => urls.push(url), { probe:async()=>'ok', spawnProcess: () => {
    const child = new EventEmitter(); child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; };
    processes.push(child); return child;
  } });
  t.after(() => tunnel.stop());
  const publish = (index, name) => processes[index].stderr.emit('data', Buffer.from(`https://${name}.trycloudflare.com`));
  return { tunnel, processes, urls, publish };
}

test('explicit renewal replaces a live tunnel; late old exit cannot erase the new URL', async t => {
  const f = fixture(t);
  const first = f.tunnel.start(1234); f.publish(0, 'first'); await first;
  assert.equal(await f.tunnel.start(1234), 'https://first.trycloudflare.com');
  const renewed = f.tunnel.start(1234, { renew: true });
  assert.equal(f.processes[0].killed, true);
  assert.equal(f.tunnel.start(1234, { renew: true }), renewed);
  f.publish(1, 'second');
  assert.equal(await renewed, 'https://second.trycloudflare.com');
  f.processes[0].emit('exit', 0);
  assert.equal(f.urls.at(-1), 'https://second.trycloudflare.com');
});

test('failed generation can retry and stopping a pending generation settles its request', async t => {
  const f = fixture(t);
  const failed = f.tunnel.start(1234);
  f.processes[0].emit('error', new Error('fixture failure'));
  await assert.rejects(failed, /TUNNEL_UNAVAILABLE/);
  const retry = f.tunnel.start(1234);
  f.tunnel.stop();
  await assert.rejects(retry, /TUNNEL_UNAVAILABLE/);
  const final = f.tunnel.start(1234); f.publish(2, 'recovered');
  assert.equal(await final, 'https://recovered.trycloudflare.com');
});

// Startup reuses an in-flight tunnel; only the explicit settings action renews it.
test('bridge passes renewal through and preserves paired devices', async () => {
  const bridge = new RemoteBridge({ port: 1234 });
  bridge.enabled = true;
  bridge.devices.set('fixture', { id: 'fixture', expires: null });
  const options = [];
  bridge.tunnel = { start: async (port, opts) => {
    assert.equal(port, 1234); options.push(opts);
    bridge.publicURL = `https://fixture-${options.length}.trycloudflare.com`;
  } };
  await bridge.temporaryURL();
  const renewed = await bridge.temporaryURL({ renew: true });
  assert.deepEqual(options, [{ renew: false }, { renew: true }]);
  assert.equal(renewed.publicURL, 'https://fixture-2.trycloudflare.com');
  assert.equal(renewed.devices.length, 1);
});

test('a rate limited tunnel says so instead of looking like a random failure', async t => {
  const f = fixture(t);
  const pending = f.tunnel.start(1234);
  f.processes[0].stderr.emit('data', Buffer.from(
    'ERR quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed',
  ));
  await assert.rejects(pending, /TUNNEL_RATE_LIMITED/);
});

test('failed temporary switch keeps the fixed origin, clearing temporary stops the tunnel', async () => {
  const bridge = new RemoteBridge({port:0});
  bridge.enabled = true;
  bridge.setURL('https://mac.example');
  const tunnel = bridge.tunnel;
  tunnel.start = async () => { tunnel.stop(); throw Error('TUNNEL_RATE_LIMITED'); };
  await assert.rejects(bridge.temporaryURL({ renew:true }), /TUNNEL_RATE_LIMITED/);
  assert.equal(bridge.status().publicURL,'https://mac.example');
  tunnel.start = async () => { tunnel.onURL('https://test.trycloudflare.com'); };
  await bridge.temporaryURL();
  assert.equal(bridge.status().temporary,true);
  let stopped = false;
  tunnel.stop = () => { stopped = true; tunnel.onURL(null); };
  bridge.setURL('');
  assert.equal(stopped,true);
  assert.equal(bridge.status().temporary,false);
  assert.equal(bridge.status().publicURL,null);
});

test('a logged URL stays private until the candidate completes the single-use public challenge',async t=>{
  const bridge=new RemoteBridge({port:0});
  t.after(()=>bridge.close());
  const {localURL}=await bridge.enable();
  const child=new EventEmitter();
  child.stderr=new EventEmitter();
  child.kill=()=>{};
  bridge.tunnel.spawnProcess=()=>child;
  let check,finish;
  bridge.tunnel.probe=value=>new Promise(resolve=>{check=value;finish=resolve;});
  const pending=bridge.temporaryURL();
  const url='https://check.trycloudflare.com';
  child.stderr.emit('data',url);
  assert.equal(bridge.publicURL,null);
  assert.equal(bridge.status().reconnecting,true);
  const {request}=await import('node:http');
  const get=(path,host=new URL(url).host)=>new Promise((resolve,reject)=>{
    request(localURL+path,{headers:{host}},res=>{res.resume();resolve(res);}).on('error',reject).end();
  });
  assert.equal((await get('/')).statusCode,403);
  assert.equal((await get(check.path,'other.trycloudflare.com')).statusCode,403);
  const proof=await get(check.path);
  assert.equal(proof.statusCode,204);
  assert.equal(proof.headers['x-pupu-check'],check.answer);
  finish('ok');
  assert.equal((await pending).publicURL,url);
  assert.notEqual((await get(check.path)).statusCode,204);
});

test('health checks distinguish an unreachable hostname from a general outage and reject impostors',async()=>{
  const {probeTunnel}=await import('../remote/remote-tunnel.mjs');
  const check={url:'https://example.trycloudflare.com',path:'/health',answer:'fixture'};
  const run=handler=>probeTunnel(check,new AbortController().signal,handler);
  assert.equal(await run(async()=>new Response(null,{status:204,headers:{'x-pupu-check':'fixture'}})),'ok');
  for(const reply of [()=>new Response('Origin error',{status:530}),()=>new Response('login'),()=>{throw Error('ECONNRESET');}]) {
    assert.equal(await run(async(url,init)=>{
      assert.equal(init.redirect,'manual');
      return init.method==='HEAD'?new Response():reply();
    }),'unreachable');
  }
  assert.equal(await run(async()=>{throw Error('offline');}),'offline');
});

test('an offline network or brief failure preserves the process, sustained public failure renews once',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const bridge=new RemoteBridge({port:39431});
  bridge.enabled=true;
  t.after(()=>bridge.close());
  const children=[];
  bridge.tunnel.spawnProcess=()=>{
    const child=new EventEmitter();
    child.stderr=new EventEmitter();
    child.kill=()=>{child.killed=true;};
    children.push(child);
    return child;
  };
  bridge.tunnel.heartbeat=100;
  bridge.tunnel.delays=[200,200];
  let result='ok';
  bridge.tunnel.probe=async()=>result;
  const step=async n=>{t.mock.timers.tick(n);await new Promise(resolve=>setImmediate(resolve));};
  const waiting=bridge.temporaryURL();
  children[0].stderr.emit('data','https://old.trycloudflare.com');
  await waiting;
  result='offline';
  await step(100); await step(15000);
  assert.equal(bridge.status().reconnecting,true);
  result='ok';
  await step(15000);
  assert.equal(bridge.status().reconnecting,false);
  result='unreachable';
  await step(100); await step(200);
  assert.equal(children[0].killed,undefined);
  await step(200);
  assert.ok(children[0].killed);
  assert.equal(bridge.publicURL,null);
  bridge.listen=async()=>{};
  await step(10000);
  assert.equal(children.length,2);
  result='ok';
  children[1].stderr.emit('data','https://new.trycloudflare.com');
  await step(0);
  assert.equal(bridge.publicURL,'https://new.trycloudflare.com');
  children[1].emit('exit',1);
  bridge.setURL('https://fixed.example');
  await step(300000);
  assert.equal(children.length,2);
  assert.equal(bridge.publicURL,'https://fixed.example');
});

test('a late probe cannot resurrect a tunnel after stop',async t=>{
  const f=fixture(t);
  let finish;
  f.tunnel.probe=()=>new Promise(resolve=>{finish=resolve;});
  const start=f.tunnel.start(1234);
  f.publish(0,'late');
  await f.tunnel.stop();
  finish('ok');
  await assert.rejects(start,/TUNNEL_UNAVAILABLE/);
  assert.equal(f.urls.at(-1),null);
  assert.equal(f.tunnel.ready,false);
});

test('guardian reaps its own unresponsive child when the owner disappears', {timeout:10000}, async t=>{
  const {fork}=await import('node:child_process');
  const {once}=await import('node:events');
  const guardian=fork(new URL('../remote/tunnel-guardian.mjs',import.meta.url),
    [process.execPath,'-e',"process.on('SIGTERM',()=>{});console.error(process.pid);setInterval(()=>{},1000)"],
    {execArgv:[],stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(guardian.connected)guardian.disconnect();});
  const [data]=await once(guardian.stderr,'data');
  const pid=Number(data.toString().trim());
  assert.ok(pid>0);
  const ended=once(guardian,'exit');
  guardian.disconnect();
  await ended;
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});

test('a new link can outlive negative DNS caching without publishing early',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture(t);
  let answer='unreachable';
  f.tunnel.probe=async()=>answer;
  const first=f.tunnel.start(1234);
  f.publish(0,'warming');
  for(const elapsed of [0,2000,5000,10000,15000,20000]){
    t.mock.timers.tick(elapsed);
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.deepEqual(f.urls,[]);
  assert.equal(f.processes.length,1);
  answer='ok';
  t.mock.timers.tick(15000);
  assert.equal(await first,'https://warming.trycloudflare.com');
});

test('desktop settings remain usable while DNS lags and a real pairing confirms the registered host',async t=>{
  const bridge=new RemoteBridge({port:0});
  t.after(()=>bridge.close());
  const {localURL,code}=await bridge.enable();
  const child=new EventEmitter();
  child.stderr=new EventEmitter();
  child.kill=()=>{};
  bridge.tunnel.spawnProcess=()=>child;
  bridge.tunnel.probe=async()=>'unreachable';
  const state=await bridge.desktopTunnel();
  assert.equal(state.reconnecting,true);
  const origin='https://preview.trycloudflare.com';
  child.stderr.emit('data',origin);
  assert.equal(bridge.status().checkingURL,null);
  child.stderr.emit('data','\nINF Registered tunnel connection connIndex=0');
  assert.equal(bridge.status().checkingURL,origin);
  assert.equal(bridge.status().publicURL,null);
  const {request}=await import('node:http');
  const pair=(host,code)=>new Promise((resolve,reject)=>{
    const req=request(localURL+'/api/pair',{method:'POST',headers:{host:new URL(host).host,origin:host,'content-type':'application/json'}},res=>{
      res.resume();resolve(res.statusCode);
    });
    req.on('error',reject);
    req.end(JSON.stringify({code}));
  });
  assert.equal(await pair('https://other.trycloudflare.com',code),403);
  assert.equal(await pair(origin,'wrong'),403);
  assert.equal(bridge.status().publicURL,null);
  assert.equal(await pair(origin,code),200);
  assert.equal(bridge.status().publicURL,origin);
  assert.equal(bridge.status().reconnecting,false);
  bridge.setURL('https://fixed.example');
  assert.equal(bridge.checkingURL,null);
  assert.equal(bridge.tunnel.registeredURL,null);
});

test('desktop retains a registered address past the old timeout and stops on disable',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const bridge=new RemoteBridge({});
  bridge.enabled=true;
  t.after(()=>bridge.close());
  const child=new EventEmitter();
  child.stderr=new EventEmitter();
  child.kill=()=>{child.killed=true;};
  bridge.tunnel.spawnProcess=()=>child;
  bridge.tunnel.probe=async()=>'unreachable';
  await bridge.desktopTunnel();
  const origin='https://waiting.trycloudflare.com';
  child.stderr.emit('data',origin+'\nINF Registered tunnel connection');
  for(let i=0;i<10;i++){
    t.mock.timers.tick(15000);
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.equal(bridge.status().checkingURL,origin);
  assert.equal(child.killed,undefined);
  await bridge.disable();
  assert.equal(child.killed,true);
  assert.equal(bridge.status().checkingURL,null);
});

test('retry replaces a pending desktop request and ignores late events from the previous attempt',async t=>{
  const bridge=new RemoteBridge({});
  bridge.enabled=true;
  t.after(()=>bridge.close());
  const children=[];
  bridge.tunnel.spawnProcess=()=>{
    const child=new EventEmitter();
    child.stderr=new EventEmitter();
    child.kill=()=>{child.killed=true;};
    children.push(child);
    return child;
  };
  bridge.tunnel.probe=async()=>'offline';
  assert.equal((await bridge.desktopTunnel()).generating,true);
  assert.equal((await bridge.desktopTunnel()).generating,true);
  assert.equal(children.length,2);
  assert.equal(children[0].killed,true);
  children[0].emit('exit',1);
  assert.equal(bridge.status().generating,true);
  children[1].emit('exit',1);
  assert.equal(bridge.status().generationFailed,true);
  assert.equal(bridge.status().generating,false);
  assert.equal((await bridge.desktopTunnel()).generationFailed,false);
  const origin='https://retry.trycloudflare.com';
  children[2].stderr.emit('data',origin+'\nINF Registered tunnel connection');
  assert.equal(bridge.status().checkingURL,origin);
  assert.equal(bridge.status().generating,false);
});
