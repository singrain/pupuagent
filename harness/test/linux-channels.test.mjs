import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ChannelGateway } from '../channels/gateway.mjs';
import { LinuxChannels } from '../channels/linux-channels.mjs';
import { SessionHistory } from '../store/history.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';

async function until(check) {
  for (let i=0;i<200;i++) { if (check()) return; await sleep(10); }
  assert.fail('condition not met');
}
const ok = () => true;
const fixture = async t => {
  const root = await mkdtemp(join(tmpdir(),'pupu-channel-'));
  const turns = [], frames = [], posts = [], updates = [], sockets = [];
  const history = new SessionHistory(root);
  const gateway = new ChannelGateway({root, history, runTurn:async turn => {
    turns.push(turn);
    turn.onDelta('partial');
    return 'reply ' + turn.text;
  }});
  let status = 'confirmed', rejected = false, failSend = false;
  const socketFactory = () => {
    const socket = new EventEmitter();
    sockets.push(socket);
    socket.send = raw => {
      const frame = JSON.parse(raw);
      frames.push(frame);
      if (frame.cmd !== 'aibot_respond_msg') queueMicrotask(() => socket.emit('message',
        JSON.stringify({headers:frame.headers, errcode:rejected ? 400 : 0})));
    };
    socket.close = () => socket.emit('close');
    queueMicrotask(() => socket.emit('open'));
    return socket;
  };
  const fetcher = async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    const route = new URL(url).pathname.split('/').pop();
    if (route === 'get_bot_qrcode') return Response.json({qrcode:'private-qr', qrcode_img_content:'https://example.invalid/scan'});
    if (route === 'get_qrcode_status') return Response.json({status, bot_token:'private-token', ilink_user_id:'wx-owner',
      ilink_bot_id:'wx-bot', redirect_host:'evil.invalid', baseurl:'https://ilinkai.weixin.qq.com'});
    assert.equal(opts.headers.Authorization, 'Bearer private-token');
    const body = JSON.parse(opts.body);
    posts.push({route,body});
    if (route === 'sendmessage') return Response.json({ret:failSend ? -1 : 0});
    assert.equal(route, 'getupdates');
    if (updates.length) return Response.json(updates.shift());
    return new Promise((_,reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason), {once:true}));
  };
  const create = () => new LinuxChannels({root,gateway,fetcher,socketFactory});
  let manager = create();
  t.after(async () => {
    await manager.close();
    await Promise.allSettled(gateway.queues.values());
    await rm(root,{recursive:true,force:true});
  });
  return {root,turns,frames,posts,updates,sockets,gateway,
    send:(channelId,action,extra={},device='admin',auth=ok) => manager.manage({channelId,action,...extra},device,auth),
    restart:async () => { await manager.close(); manager=create(); await manager.start(); },
    state:() => manager.state(), status:s => status=s, reject:v => rejected=v, failSend:v => failSend=v };
};
const wecom = {owner:'trusted', botId:'id', secret:'private-wecom'};
const inbound = (socket, user, id, type='single') => socket.emit('message',JSON.stringify({
  cmd:'aibot_msg_callback',headers:{req_id:'req'+id}, body:{msgid:id, chattype:type,chatid:'room',
    from:{userid:user},msgtype:'text',text:{content:'hello'}}}));
test('Linux WeCom checks owner, acknowledgement, persistence and account changes', async t => {
  const f = await fixture(t);
  f.reject(true);
  await assert.rejects(f.send('wecom','connect',wecom));
  assert.equal(f.state()[0].configured,false);
  f.reject(false);
  const info = await f.send('wecom','connect',wecom);
  assert.ok(!JSON.stringify(info).includes(wecom.secret));
  const socket = f.sockets.at(-1);
  inbound(socket,'other','1');
  inbound(socket,'trusted','2','group');
  inbound(socket,'trusted','3');
  inbound(socket,'trusted','3');
  await until(() => f.frames.some(x=>x.body?.stream?.finish));
  assert.equal(f.turns.length,1);
  const {channel,session} = f.turns[0];
  const reminder = () => f.gateway.sendToChat({...channel,content:'tick'});
  assert.ok((await reminder()).ok);
  f.reject(true);
  assert.equal((await reminder()).ok,false);
  const bot = f.gateway.connections.get('wecom').bot;
  bot.reconnectCeilingMs = 10;
  socket.close();
  await until(()=>f.sockets.length >= 3);
  f.reject(false);
  await until(()=>f.state()[0].status === 'online');
  assert.ok((await reminder()).ok);
  await f.send('wecom','disconnect');
  assert.equal((await reminder()).ok,false);
  await f.send('wecom','resume');
  await f.restart();
  await until(()=>f.state()[0].status === 'online');
  inbound(f.sockets.at(-1),'trusted','4');
  await until(()=>f.turns.length===2);
  assert.equal(f.turns[1].session.id,session.id);
  await f.send('wecom','forget');
  await f.send('wecom','connect',{...wecom,owner:'next'});
  assert.equal((await reminder()).ok,false);
  inbound(f.sockets.at(-1),'next','5');
  await until(()=>f.turns.length===3);
  assert.notEqual(f.turns[2].session.id,session.id);
});
test('Weixin scan is bound to its admin, rejects foreign redirects, cancellation and revoked access',async t=>{
  const f = await fixture(t);
  const {ticket,image} = await f.send('weixin','qr');
  assert.match(image,/^data:image\/png;base64,/);
  await assert.rejects(f.send('weixin','poll',{ticket},'other'));
  f.status('scaned_but_redirect');
  await assert.rejects(f.send('weixin','poll',{ticket}),/WEIXIN_HOST/);
  f.status('need_verifycode');
  assert.equal((await f.send('weixin','poll',{ticket})).status,'need_verifycode');
  f.status('confirmed');
  let checks=0;
  await assert.rejects(f.send('weixin','poll',{ticket,verification:'123'},'admin',()=>++checks===1));
  await f.send('weixin','cancel',{ticket});
  await assert.rejects(f.send('weixin','poll',{ticket}));
  assert.equal(f.state()[1].configured,false);
});
test('Weixin only replies to owner, retains cursor and context, routes reminders and reports failure',async t=>{
  const f = await fixture(t);
  const msg = {message_id:'1',message_type:1,from_user_id:'wx-owner',context_token:'private-context',
    item_list:[{type:1,text_item:{text:'test'}}]};
  f.updates.push({get_updates_buf:'cursor-1',msgs:[{...msg,from_user_id:'other'}, {...msg,group_id:'room'},msg,msg]});
  const {ticket} = await f.send('weixin','qr');
  const state = await f.send('weixin','poll',{ticket});
  assert.doesNotMatch(JSON.stringify(state),/private-/);
  const sent = () => f.posts.filter(x=>x.route==='sendmessage');
  await until(()=>sent().length===1);
  assert.equal(f.turns.length,1);
  assert.equal(sent()[0].body.msg.context_token,'private-context');
  assert.equal(sent()[0].body.msg.item_list[0].text_item.text,'reply test');
  assert.equal(sent()[0].body.msg.to_user_id,'wx-owner');
  const target=f.turns[0].channel;
  const scheduler = new Scheduler(f.root,{findBinding:(...a)=>f.gateway.registry.binding(...a)});
  scheduler.tasks.push({id:'one',kind:'reminder',status:'pending'});
  await scheduler.setChannel('one','weixin',target.chatKey);
  assert.equal(scheduler.tasks[0].target.channelId,'weixin');
  await f.restart();
  await until(()=>f.posts.at(-1).body.get_updates_buf==='cursor-1');
  assert.ok((await f.gateway.sendToChat({...target,content:'reminder'})).ok);
  assert.equal(sent().at(-1).body.msg.context_token,'private-context');
  f.failSend(true);
  assert.equal((await f.gateway.sendToChat({...target,content:'test'})).ok,false);
  const file=join(f.root,'linux-weixin.json');
  assert.equal((await stat(file)).mode & 0o777,0o600);
  assert.doesNotMatch(await readFile(join(f.root,'channel-bindings.json'),'utf8'),/private-/);
  await f.send('weixin','forget');
  await assert.rejects(stat(file),{code:'ENOENT'});
});

test('Weixin resumes from temporary errors, stops on expired token and stays disconnected on restart',async t=>{
  const f = await fixture(t);
  f.updates.push({ret:-1},{ret:-14});
  const {ticket} = await f.send('weixin','qr');
  await f.send('weixin','poll',{ticket});
  await until(()=>f.state()[1].status==='reconnecting');
  await until(()=>f.state()[1].status==='expired');
  assert.equal(f.posts.length,2);
  await f.send('weixin','disconnect');
  await f.restart();
  assert.equal(f.state()[1].status,'disabled');
  assert.equal(f.posts.length,2);
});

test('Weixin accepts owner voice transcripts once and asks for text when missing', async t => {
  const f = await fixture(t);
  const voice = {type:3, voice_item:{text:' 查天气 '}};
  const msg = {message_id:'1', message_type:1, from_user_id:'wx-owner', context_token:'ctx', item_list:[voice]};
  f.updates.push({get_updates_buf:'voice', msgs:[
    {...msg, from_user_id:'other'}, msg, msg,
    {...msg, message_id:'2', item_list:[{type:1,text_item:{text:'查天气'}}, voice]},
    {...msg, message_id:'3', item_list:[{type:3,voice_item:{text:' '}}]},
  ]});
  const {ticket} = await f.send('weixin','qr');
  await f.send('weixin','poll',{ticket});
  const replies = () => f.posts.filter(p => p.route === 'sendmessage').map(p => p.body.msg.item_list[0].text_item.text);
  await until(() => replies().length >= 3);
  assert.deepEqual(f.turns.map(turn => turn.text), ['查天气','查天气']);
  assert.equal(replies().filter(s => s.includes('转写文字')).length, 1);
});
