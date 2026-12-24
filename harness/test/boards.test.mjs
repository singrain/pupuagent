import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Boards } from '../remote/boards.mjs';
import { endpoints,open,seal } from '../remote/board-link.mjs';
import { RemoteBridge } from '../remote/remote.mjs';

const lan = n=>({start(){},stop(){},announce(){},addresses:()=>['http://192.168.0.'+n+':39432']});
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'boards-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const n of [1,2,3]) await mkdir(join(root,String(n)));
  let up=true;
  const packets=[];
  function instance(n) {
    const b=new Boards(join(root,String(n)),{lan:lan(n),publicURL:()=> 'https://device'+n+'.trycloudflare.com',
      transport:async (url,p)=>{
        packets.push({url,p});
        if(!up) throw Error('offline');
        return (n===1?right:left).receive(p,url.startsWith('https'));
      }});
    b.tick=()=>{};
    t.after(()=>b.close());
    return b;
  }
  const left=instance(1), right=instance(2);
  for(const b of [left,right]) await b.action({action:'settings',enabled:true,internet:true});
  const {boards:[{id}]}=await left.action({action:'create',title:'Weekly',name:'Alice'});
  await left.action({action:'write',id,body:'private before approval',pin:true});
  const {invitation}=await left.action({action:'invite',id});
  await right.action({action:'join',invitation,name:'Bob'});
  await right.sync(id);
  const code=right.view().boards[0].code;
  return {left,right,id,code,invitation,packets,online:v=>up=v,instance,
    approve:async()=>{await left.action({action:'accept',id,code}); await right.sync(id);}};
}
test('no copy before matching confirmation, no reuse of the invite or browser pairing', async t=>{
  const {left,right,id,code,invitation,packets,approve,instance}=await fixture(t);
  assert.equal(left.view().boards[0].code,code);
  assert.equal(right.view().boards[0].other.cards.length,0);
  await assert.rejects(left.action({action:'accept',id,code:'BAD'}));
  await approve();
  assert.equal(right.view().boards[0].other.cards[0].body,'private before approval');
  assert.ok(!JSON.stringify(packets).includes('private before approval'));
  assert.ok(!JSON.stringify(left.view()).includes(left.data.boards[0].key));
  const third=instance(3);
  await third.action({action:'settings',enabled:true});
  await third.action({action:'join',name:'Charlie',invitation});
  await third.sync(id);
  assert.equal(third.view().boards[0].other.rev,0);
  await assert.rejects(left.receive(packets.at(-1).p,false));
  await assert.rejects(left.action({action:'join',name:'Other',invitation:'123456789012'}));
  assert.deepEqual(endpoints(['http://127.0.0.1:39432','https://example.org','http://169.254.169.254:39432','http://192.168.1.2:80','https://x.trycloudflare.com@evil.com']),[]);
});
test('both replicas save offline, merge after restart, and stop exchanging on unlink',async t=>{
  const {left,right,id,approve,online,instance}=await fixture(t);
  await approve();
  online(false);
  await left.action({action:'write',id,body:'left'});
  await right.action({action:'write',id,body:'right',reply:right.view().boards[0].other.cards[0].id});
  await left.sync(id);
  const next=instance(2);
  await next.restore();
  assert.equal(next.view().boards[0].mine.cards.length,1);
  online(true);
  await next.sync(id);
  assert.equal(left.view().boards[0].other.cards[0].body,'right');
  const board=next.view().boards[0];
  assert.deepEqual(board.other.cards.map(c=>c.body),['private before approval','left']);
  await assert.rejects(next.action({action:'write',id,edit:board.other.cards[0].id,rev:1,body:'overwrite'}));
  await assert.rejects(next.action({action:'write',id,edit:board.mine.cards[0].id,rev:0,body:'stale'}));
  await left.action({action:'unlink',id});
  await next.action({action:'write',id,body:'not shared'});
  await next.sync(id);
  assert.equal(left.view().boards[0].other.rev,1);
  assert.equal(left.view().boards[0].state,'archived');
});
test('model access is explicit and drafts stay local until reviewed',async t=>{
  const {left,right,id,approve}=await fixture(t);
  await approve();
  assert.deepEqual(left.tools(),[]);
  await left.action({action:'agent',id,enabled:true});
  const [tool]=left.tools();
  await tool.execute('call',{action:'draft',id,body:'For review'});
  await right.sync(id);
  assert.equal(right.view().boards[0].other.rev,1);
  await left.action({action:'publish',id,draft:left.view().boards[0].drafts[0].id});
  await right.sync(id);
  assert.equal(right.view().boards[0].other.cards[1].agent,true);
  await left.action({action:'agent',id,enabled:false});
  await assert.rejects(tool.execute('call',{action:'read',id}));
});
test('LAN first, authenticated discovery and cloud failover without web access',async t=>{
  const {left,right,id,approve,packets}=await fixture(t);
  await approve();
  const transport=left.transport;
  left.transport=async (url,p)=>{ if(url.startsWith('http:')) throw Error('offline'); return transport(url,p); };
  await left.action({action:'write',id,body:'via relay'});
  await left.sync(id);
  assert.match(packets.at(-1).url,/trycloudflare/);
  assert.equal(right.view().boards[0].other.cards.at(-1).body,'via relay');
  await assert.rejects(right.receive(packets.at(-1).p,true));
  const key=left.data.boards[0].key;
  const msg=await open(packets.at(-1).p.box,key);
  await left.discover({id,box:await seal({...msg,side:1,kind:'lan'},key)},'http://192.168.0.4:39432');
  assert.ok(left.data.boards[0].routes.includes('http://192.168.0.4:39432'));
  await left.action({action:'settings',enabled:true,internet:false});
  const count=packets.length;
  await left.sync(id);
  assert.equal(packets.length,count);
});
test('web and boards share tunnel lifetime but not authority',async t=>{
  const root=await mkdtemp(join(tmpdir(),'boards-http-'));
  const bridge=new RemoteBridge({root,port:0,collaboration:true});
  bridge.boards.lan=lan(1);
  t.after(async()=>{bridge.close();await rm(root,{recursive:true,force:true});});
  await bridge.restore();
  const {localURL,code}=await bridge.enable();
  const url='https://fixture.trycloudflare.com';
  let stopped=0;
  bridge.tunnel.start=async()=>{bridge.tunnel.onURL(url);return url;};
  bridge.tunnel.stop=()=>{stopped++;bridge.tunnel.onURL(null);};
  await bridge.temporaryURL();
  const post=(route,body,headers={})=>fetch(localURL+route,{method:'POST',headers:{origin:localURL,'content-type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await post('/api/boards',{action:'settings',enabled:true,internet:true})).status,200);
  assert.equal((await post('/api/boards',{action:'list'},{'cf-ray':'proxy'})).status,403);
  assert.equal((await post('/api/boards',{action:'list'},{origin:'https://other.example'})).status,403);
  assert.equal((await post('/api/pair',{code})).status,200);
  await bridge.disable();
  assert.equal(stopped,0);
  assert.equal(bridge.boards.url(),url);
  assert.equal((await post('/api/pair',{code})).status,503);
  assert.equal((await fetch(localURL+'/boards')).status,200);
  await bridge.boards.action({action:'settings',enabled:false});
  assert.equal(stopped,1);
});

test('one reachable peer can learn a rotated tunnel address and reject arbitrary URLs',async t=>{
  const {left,right,approve,id}=await fixture(t);
  await approve();
  left.publicURL=()=> 'https://changed.trycloudflare.com';
  left.transport=async (url,p)=>{
    if(!url.startsWith('https:')) throw Error('no LAN');
    return right.receive(p,true);
  };
  await left.sync(id);
  const routes=()=>right.data.boards[0].routes.filter(url=>url.startsWith('https:'));
  assert.deepEqual(routes(),[left.url()]);
  await assert.rejects(right.action({action:'route',id,url:'https://example.org'}));
  const url='https://manual.trycloudflare.com';
  await right.action({action:'route',id,url});
  assert.deepEqual(routes(),[url]);
});

test('Linux board management requires administrator pairing and CSRF protection',async t=>{
  const root=await mkdtemp(join(tmpdir(),'boards-linux-'));
  const bridge=new RemoteBridge({root,collaboration:true,headless:true,linuxSettings:{},port:0});
  bridge.boards.lan=lan(1);
  t.after(async()=>{bridge.close();await rm(root,{recursive:true,force:true});});
  await bridge.restore();
  const {localURL}=await bridge.enable();
  for(const admin of [false,true]) {
    const {code}=bridge.pairing(admin);
    const headers={origin:localURL,'content-type':'application/json'};
    const paired=await fetch(localURL+'/api/pair',{method:'POST',headers,body:JSON.stringify({code})});
    assert.equal(paired.status,200);
    const {csrf}=await paired.json();
    headers.cookie=paired.headers.get('set-cookie').split(';')[0];
    const api=localURL+'/api/boards';
    const post=()=>fetch(api,{method:'POST',headers,body:JSON.stringify({action:'list'})});
    assert.equal((await fetch(api,{headers})).status,admin?200:403);
    assert.equal((await post()).status,403);
    headers['x-pupu-csrf']=csrf;
    assert.equal((await post()).status,admin?200:403);
  }
});

test('only the active tunnel host can exchange board packets with Web disabled',async t=>{
  const {request}=await import('node:http');
  const {left,right,id,approve}=await fixture(t);
  await approve();
  const bridge=new RemoteBridge({port:0});
  bridge.boards=left;
  bridge.tunnelURL=left.url();
  await bridge.listen();
  t.after(()=>bridge.close());
  const send=(host,path,packet)=>new Promise((resolve,reject)=>{
    const req=request(bridge.status().localURL+path,{
      method:'POST',headers:{host,'content-type':'application/json'},
    },res=>{
      let body='';
      res.on('data',part=>body+=part);
      res.on('end',()=>resolve({status:res.statusCode,body}));
    });
    req.on('error',reject);
    req.end(JSON.stringify(packet));
  });
  const host=new URL(left.url()).host;
  right.transport=async(url,p)=>{
    if(!url.startsWith('https:')) throw Error('no LAN');
    return JSON.parse((await send(host,'/collab/v1',p)).body);
  };
  await right.action({action:'write',id,body:'Cloud only'});
  await right.sync(id);
  assert.equal(left.view().boards[0].other.cards[0].body,'Cloud only');
  assert.equal((await send(host,'/api/boards',{})).status,503);
  assert.equal((await send('old.trycloudflare.com','/collab/v1',{})).status,404);
  await left.action({action:'settings',enabled:true,internet:false});
  assert.equal((await send(host,'/collab/v1',{})).status,404);
});
