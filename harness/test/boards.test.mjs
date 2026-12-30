import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Boards } from '../remote/boards.mjs';
import { endpoints,open,seal } from '../remote/board-link.mjs';
import { RemoteBridge } from '../remote/remote.mjs';

const lan = n=>({start(){},stop(){},announce(){},addresses:()=>['http://192.168.0.'+n+':39432']});
async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'boards-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  for(const n of [1,2,3,4,5]) await mkdir(join(root,String(n)));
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
test('Pupu participation defaults on, can be paused, and writing publishes directly',async t=>{
  const {left,right,id,approve}=await fixture(t);
  await approve();
  const [tool]=left.tools();
  assert.ok(tool, 'the shared board tool stays available so a forwarded invitation can be joined');
  const listed=JSON.parse((await tool.execute('list',{action:'list'})).content[0].text);
  assert.equal(listed.length,1,'new boards enable this side\'s Pupu by default');
  assert.deepEqual(listed[0].me,{name:'Alice',participating:true});
  assert.deepEqual(listed[0].peer,{name:'Bob',participating:true});
  const before=JSON.parse((await tool.execute('read-default',{action:'read',id})).content[0].text);
  assert.equal(before.me.pupuName,'Alice · Pupu');
  assert.equal(before.peer.pupuName,'Bob · Pupu');
  assert.equal(before.cards[0].author,'human');
  assert.equal(before.cards[0].authorName,'Alice');
  await left.action({action:'agent',id,enabled:false});
  assert.deepEqual(JSON.parse((await tool.execute('list-paused',{action:'list'})).content[0].text),[]);
  await assert.rejects(tool.execute('read-paused',{action:'read',id}));
  await left.action({action:'agent',id,enabled:true});
  const posted=JSON.parse((await tool.execute('write-direct',{action:'write',id,body:'Direct post'})).content[0].text);
  assert.equal(posted.status,'published');
  assert.ok(posted.id);
  assert.equal(left.view().boards[0].drafts.length,0,'new agent messages do not wait in drafts');
  assert.ok(left.view().boards[0].mine.cards.some(c=>c.agent && c.body==='Direct post'));
  const alias=JSON.parse((await tool.execute('write-alias',{action:'draft',id,body:'Legacy alias'})).content[0].text);
  assert.equal(alias.status,'published');
  await right.sync(id);
  const other=right.view().boards[0].other;
  assert.equal(other.rev,3);
  assert.deepEqual(other.cards.filter(c=>c.agent).map(c=>c.body),['Direct post','Legacy alias']);
  const seen=JSON.parse((await right.tools()[0].execute('read-peer',{action:'read',id})).content[0].text);
  assert.equal(seen.peer.name,'Alice');
  const authored=seen.cards.find(card=>card.agent && card.body==='Direct post');
  assert.equal(authored.side,'peer');
  assert.equal(authored.author,'pupu');
  assert.equal(authored.authorName,'Alice · Pupu');
  assert.equal(authored.authorSide,'对方');
  await left.action({action:'profile',id,name:'小艾'});
  const renamed=JSON.parse((await tool.execute('read-renamed',{action:'read',id})).content[0].text);
  assert.equal(renamed.me.name,'小艾');
  assert.equal(renamed.cards.find(card=>card.agent && card.body==='Direct post').authorName,'小艾 · Pupu');
  await left.action({action:'agent',id,enabled:false});
  await right.sync(id);
  assert.equal(right.view().boards[0].peer,'小艾');
  assert.equal(right.view().boards[0].peerAgent,false);
});

test('joining without a name never stores the pronoun and explicit participation opt-out persists', async t => {
  const {left,approve,instance}=await fixture(t);
  await approve();
  const created=await left.action({action:'create',title:'Names',name:'Alice'});
  const id=created.boards.at(-1).id;
  assert.equal(created.boards.at(-1).agent,true,'create defaults participation on');
  const off=await left.action({action:'create',title:'No agent',name:'Alice',agent:false});
  assert.equal(off.boards.at(-1).agent,false,'explicit opt-out is kept');
  await left.restore();
  assert.equal(left.view().boards.find(b=>b.title==='No agent').agent,false,'explicit opt-out survives restart');
  const {invitation}=await left.action({action:'invite',id});
  const target=instance(3);
  const joined=await target.action({action:'join',invitation});
  const board=joined.boards.at(-1);
  assert.ok(board.name && board.name!=='我','join uses a real default display name, not 我');
  assert.equal(board.agent,true,'join defaults participation on');
  assert.equal(board.peerAgent,true,'peer participation status is carried by the invite');
  await target.action({action:'profile',id,name:'Bob'});
  assert.equal(target.view().boards.at(-1).name,'Bob');
  await target.restore();
  assert.equal(target.view().boards.at(-1).name,'Bob');
  const optedOut=instance(4);
  const second=await optedOut.action({action:'join',invitation,name:'Carol',agent:false});
  assert.equal(second.boards.at(-1).agent,false,'join can opt this side out explicitly');
  await optedOut.restore();
  assert.equal(optedOut.view().boards.at(-1).agent,false,'explicit join opt-out survives restart');
  const legacy=instance(5);
  await writeFile(legacy.file,JSON.stringify({enabled:true,internet:false,boards:[{
    id:'legacy-board',title:'Legacy',name:'我',peer:'我',side:0,state:'local',agent:false,
    mine:{rev:0,cards:[]},other:{rev:0,cards:[]},drafts:[],
  }]}));
  await legacy.restore();
  const old=legacy.view().boards[0];
  assert.notEqual(old.name,'我','legacy default pronoun name is migrated');
  assert.equal(old.peer,'对方');
  assert.equal(old.agent,true,'legacy boards default participation is repaired');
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

test('replies keep their own pin independently from root cards', async t => {
  const {left,id}=await fixture(t);
  await left.action({action:'write',id,body:'top',pin:true});
  const root=left.view().boards[0].mine.cards.find(c=>c.body==='top');
  await left.action({action:'write',id,body:'reply',reply:root.id,pin:true});
  const cards=left.view().boards[0].mine.cards;
  assert.equal(cards.find(c=>c.body==='top').pin,true);
  assert.equal(cards.find(c=>c.body==='reply').pin,true);
  await left.action({action:'write',id,body:'unpinned reply',reply:root.id,pin:false});
  assert.equal(left.view().boards[0].mine.cards.find(c=>c.body==='unpinned reply').pin,false);
});

test('only the owning side can delete a card and its replies stay hidden across sync', async t => {
  const {left,right,id,approve}=await fixture(t);
  await approve();
  const root=left.view().boards[0].mine.cards.find(c=>c.body==='private before approval');
  await right.action({action:'write',id,body:'peer reply',reply:root.id});
  await right.sync(id);
  const peerReply=left.view().boards[0].other.cards.find(c=>c.body==='peer reply');
  assert.ok(peerReply);
  await left.action({action:'write',id,body:'nested left reply',reply:peerReply.id});
  await left.sync(id);
  const [leftTool]=left.tools();
  const underThread=JSON.parse((await leftTool.execute('write-under-thread',{action:'write',id,body:'agent reply under thread',reply:peerReply.id})).content[0].text);
  assert.equal(underThread.status,'published');
  assert.ok(left.view().boards[0].mine.cards.some(c=>c.body==='agent reply under thread'));

  await assert.rejects(right.action({action:'delete',id,cardId:root.id}), 'cannot delete the peer\'s card');
  await assert.rejects(left.action({action:'delete',id,cardId:peerReply.id}), 'cannot delete the peer\'s reply');
  const beforeRev=left.view().boards[0].mine.rev;
  await left.action({action:'delete',id,cardId:root.id});
  const leftBoard=left.view().boards[0];
  assert.equal(leftBoard.mine.rev,beforeRev+1);
  assert.deepEqual(leftBoard.mine.cards,[]);
  assert.deepEqual(leftBoard.other.cards,[], 'peer reply under the deleted root is hidden');
  await assert.rejects(left.action({action:'write',id,body:'late reply',reply:root.id}));
  const read=JSON.parse((await leftTool.execute('read-after-delete',{action:'read',id})).content[0].text);
  assert.deepEqual(read.cards,[], 'agent read hides cards under a deleted thread');

  await right.sync(id);
  const rightBoard=right.view().boards[0];
  assert.deepEqual(rightBoard.other.cards,[]);
  assert.deepEqual(rightBoard.mine.cards,[], 'the peer\'s own reply is hidden once its parent is gone');
  assert.ok(right.data.boards[0].mine.cards.some(c=>c.body==='peer reply'), 'peer storage stays intact');

  await right.action({action:'write',id,body:'second root'});
  await right.sync(id);
  const second=right.view().boards[0].mine.cards.find(c=>c.body==='second root');
  assert.ok(left.view().boards[0].other.cards.some(c=>c.id===second.id));
  await left.action({action:'write',id,body:'second reply',reply:second.id});
  await left.sync(id);
  const secondReply=left.view().boards[0].mine.cards.find(c=>c.body==='second reply');
  await right.sync(id);
  assert.ok(right.view().boards[0].other.cards.some(c=>c.body==='second reply'));
  await right.action({action:'write',id,body:'nested peer reply',reply:secondReply.id});
  await right.sync(id);
  assert.ok(left.view().boards[0].other.cards.some(c=>c.body==='nested peer reply'));

  await left.action({action:'delete',id,cardId:secondReply.id});
  const afterReply=left.view().boards[0];
  assert.ok(!afterReply.mine.cards.some(c=>c.body==='second reply'));
  assert.ok(!afterReply.other.cards.some(c=>c.body==='nested peer reply'));
  assert.ok(afterReply.other.cards.some(c=>c.body==='second root'), 'deleting a reply keeps its thread root');
  await assert.rejects(left.action({action:'write',id,body:'reply to deleted reply',reply:secondReply.id}));
  await right.sync(id);
  const rightAfter=right.view().boards[0];
  assert.ok(rightAfter.mine.cards.some(c=>c.body==='second root'));
  assert.ok(!rightAfter.mine.cards.some(c=>c.body==='nested peer reply'));
  assert.ok(!rightAfter.other.cards.some(c=>c.body==='second reply'));
});

test('linked, archived, local and pending boards can all be deleted locally', async t => {
  const {left,right,id,approve,instance}=await fixture(t);
  await approve();
  assert.equal(left.view().boards[0].state,'linked');
  await left.action({action:'remove',id});
  assert.equal(left.view().boards.length,0);
  const made=await left.action({action:'create',title:'Local only',name:'Alice'});
  const lid=made.boards[0].id;
  await left.action({action:'remove',id:lid});
  assert.equal(left.view().boards.length,0);
  const pending=await left.action({action:'create',title:'Pending',name:'Alice'});
  const pid=pending.boards[0].id;
  const {invitation}=await left.action({action:'invite',id:pid});
  const third=instance(3);
  await third.action({action:'settings',enabled:true});
  await third.action({action:'join',invitation,name:'Bob'});
  assert.equal(third.view().boards[0].state,'joining');
  await third.action({action:'remove',id:pid});
  assert.equal(third.view().boards.length,0);
  await right.action({action:'unlink',id});
  assert.equal(right.view().boards[0].state,'archived');
  await right.action({action:'remove',id});
  assert.equal(right.view().boards.length,0);
});

for (const headless of [false,true]) test((headless?'Linux':'Desktop')+' board management allows any paired web device with CSRF protection',async t=>{
  const root=await mkdtemp(join(tmpdir(),'boards-linux-'));
  const bridge=new RemoteBridge({root,collaboration:true,headless,linuxSettings:{},port:0});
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
    const api=localURL+'/api/boards?paired=1';
    assert.equal((await fetch(api)).status,401);
    const post=()=>fetch(api,{method:'POST',headers,body:JSON.stringify({action:'list'})});
    assert.equal((await fetch(api,{headers})).status,200);
    assert.equal((await post()).status,403);
    headers['x-pupu-csrf']=csrf;
    assert.equal((await post()).status,200);
  }
});

test('Linux web shows shared boards to every paired user, not only administrators',async t=>{
  const app=await readFile(new URL('../remote/remote-web/app.js',import.meta.url),'utf8');
  const style=await readFile(new URL('../remote/remote-web/style.css',import.meta.url),'utf8');
  const remote=await readFile(new URL('../remote/remote.mjs',import.meta.url),'utf8');
  assert.match(app,/const hasSharedBoards = Number\(state\.sharedSpace\?\.boards\) > 0;/);
  assert.match(app,/\$\('boardOpen'\)\.hidden = !hasSharedBoards;/);
  assert.match(remote,/sharedSpace: this\.boards\?\.status\(\)/,
    'the remote state payload carries shared-space attention for the web shell');
  assert.match(app,/sharedSpaceAttention = hasSharedBoards \? \(Number\(state\.sharedSpace\?\.total\) \|\| 0\) : 0;/);
  assert.match(app,/classList\.toggle\('shared-unread'/);
  assert.match(app,/\['boardOpen', 'sideSettings', 'mobileSettings'\]/);
  assert.match(style,/\.shared-unread::after/);
});

test('an agent joins a shared board from a forwarded invitation and still needs owner confirmation',async t=>{
  const {left,id:linked,approve,instance}=await fixture(t);
  await approve();
  const target=instance(3);
  const transport=target.transport;
  target.transport=async (url,p)=>{
    if(url.startsWith('http:')) throw Error('off the inviter LAN');
    return transport(url,p);
  };
  const created=await left.action({action:'create',title:'Agent invite',name:'Alice'});
  const id=created.boards.at(-1).id;
  await left.action({action:'write',id,body:'shared after join'});
  const {invitation}=await left.action({action:'invite',id});
  const [tool]=target.tools();
  assert.ok(tool,'a fresh device exposes shared_board for joining');
  const joined=JSON.parse((await tool.execute('join-forward',{action:'join',
    invitation:'同事发来的共享空间邀请：\n'+invitation+'\n请帮我加入',name:'Bob'})).content[0].text);
  assert.equal(joined.joined,true);
  assert.equal(joined.state,'joining');
  assert.equal(target.data.enabled,true,'joining enables local board sync when needed');
  assert.equal(target.data.internet,true,'a cloud route in the invitation enables cross-network sync automatically');
  await target.change(d=>{d.internet=false;});
  await target.restore();
  assert.equal(target.internet,true,'restore repairs a pending join that still needs cloud sync');
  assert.equal(target.view().boards[0].other.cards.length,0,'no cards before the inviter approves');
  let candidate;
  for(let i=0;i<100 && !candidate;i++) {
    await target.sync(joined.id);
    candidate=left.view().boards.find(b=>b.id===joined.id)?.candidate;
    if(!candidate) await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.ok(candidate,'the inviter receives the join request');
  const code=left.view().boards.find(b=>b.id===joined.id).code;
  assert.equal(code,joined.code);
  await assert.rejects(target.tools()[0].execute('read-before',{action:'read',id:joined.id}));
  const inviterTool=left.tools()[0];
  await assert.rejects(inviterTool.execute('accept-bad',{action:'accept',code:'0000000000'}));
  const accepted=JSON.parse((await inviterTool.execute('accept-good',{action:'accept',code:code.toLowerCase()})).content[0].text);
  assert.equal(accepted.accepted,true);
  assert.equal(accepted.state,'linked');
  for(let i=0;i<100 && target.view().boards[0].state!=='linked';i++) {
    await target.sync(joined.id);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.equal(target.view().boards[0].state,'linked');
  assert.equal(target.view().boards[0].other.cards.at(-1).body,'shared after join');
});

test('board shell and white Pupu icon stay reachable while remote chat is disabled', async t => {
  const bridge = new RemoteBridge({ port: 0 });
  bridge.boards = { close() {} };
  await bridge.listen();
  t.after(() => bridge.close());
  const shell = await fetch(bridge.status().localURL + '/boards');
  assert.equal(shell.status, 200);
  const page = await shell.text();
  assert.match(page, /pupu-paper\.png/);
  assert.match(page, /class="wordmark"/);
  const icon = await fetch(bridge.status().localURL + '/pupu-paper.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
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

test('status reports how many shared boards exist so the entry can stay hidden', async t => {
  const root = await mkdtemp(join(tmpdir(), 'boards-count-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const boards = new Boards(root, { lan: lan(1), publicURL: () => null });
  boards.tick = () => {};
  t.after(() => boards.close());
  assert.equal(boards.status().boards, 0);
  const created = await boards.action({ action: 'create', title: 'One', name: 'Alice' });
  const id = created.boards[0].id;
  assert.equal(boards.status().boards, 1);
  await boards.action({ action: 'remove', id });
  assert.equal(boards.status().boards, 0);
});

test('archive requires both revisions and keeps discussion out of active snapshots after restart',async t=>{
  const root=await mkdtemp(join(tmpdir(),'boards-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const left=new Boards(root,{lan:lan(1)});
  t.after(()=>left.close());
  const {boards:[{id}]}=await left.action({action:'create',title:'Weekly',name:'Alice'});
  await left.action({action:'write',id,body:'first'});
  const cardId=left.view().boards[0].mine.cards[0].id;
  const request={action:'archive',id,cardId,rev:1,peerRev:0};
  await left.action({action:'write',id,body:'second',reply:cardId});
  await assert.rejects(left.action(request));
  const {boards:[b]}=await left.action({...request,rev:2});
  assert.equal(b.capacity.cards,0);
  assert.equal(b.capacity.threads,1);
  assert.ok(!JSON.stringify(b).includes('second'));
  left.close();
  const restored=new Boards(root,{lan:lan(1)});
  t.after(()=>restored.close());
  await restored.restore();
  assert.deepEqual((await restored.action({action:'history',id})).entry.cards.map(c=>c.body),['first','second']);
});

test('reconnection bypasses idle backoff and archived copies stay local', async t=>{
  const {left,right,id,approve,online}=await fixture(t);
  await approve();
  const cardId=left.view().boards[0].mine.cards[0].id;
  await right.action({action:'write',id,reply:cardId,body:'peer response'});
  await right.sync(id);
  const board=left.view().boards[0];
  await assert.rejects(right.action({action:'archive',id,cardId,rev:1,peerRev:1}));
  online(false);
  await left.action({action:'archive',id,cardId,rev:board.mine.rev,peerRev:board.other.rev});
  await left.sync(id);
  assert.equal(left.retry.get(id).delay,12000);
  await left.sync(id);
  assert.equal(left.retry.get(id).delay,24000);
  online(true);
  await left.action({action:'sync',id});
  assert.equal(left.retry.has(id),false);
  assert.equal(right.view().boards[0].other.cards.length,0);
  assert.equal(right.view().boards[0].mine.cards.length,0);
  await assert.rejects(right.action({action:'history',id}));
  const {entry}=await left.action({action:'history',id});
  assert.equal(entry.cards.find(c=>!c.mine).body,'peer response');
});
