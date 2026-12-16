import { createInterface } from 'node:readline';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { downloadWeixinAttachments } from '../channels/weixin-media.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const image = media => ({type:2,image_item:{media}});
const file = (name,media) => ({type:4,file_item:{file_name:name,media}});
const signal = new AbortController().signal;

test('Weixin limits downloads, refuses foreign hosts and never sends bot headers to CDN', async () => {
  let calls = 0;
  const fetcher = async (url, opts) => {
    calls++;
    assert.equal(opts.headers,undefined);
    assert.equal(opts.redirect,'error');
    assert.equal(url,'https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=a%2Bb');
    return new Response(Buffer.from(png,'base64'));
  };
  const part = image({encrypt_query_param:'a+b'});
  await assert.rejects(downloadWeixinAttachments([image({full_url:'https://example.org/a'})],fetcher,signal),/MEDIA_DOWNLOAD/);
  await assert.rejects(downloadWeixinAttachments(Array(6).fill(part),fetcher,signal),/TOO_LARGE/);
  await assert.rejects(downloadWeixinAttachments([file('a.exe',{})],fetcher,signal),/MEDIA_TYPE/);
  assert.equal(calls,0);
  assert.equal((await downloadWeixinAttachments([part],fetcher,signal))[0].bytesBase64,png);
  await assert.rejects(downloadWeixinAttachments([file('a.txt',part.image_item.media)],async()=>new Response(new Uint8Array(270000)),signal),/TOO_LARGE/);
  await assert.rejects(downloadWeixinAttachments([file('a.txt',part.image_item.media)],fetcher,signal),/MEDIA_DECRYPT/);
});

for (const desktop of [true,false]) test((desktop ? 'Mac' : 'Linux')+' Weixin encrypted photo, Office/PDF/text and immediate follow-up reach the same PI session', {timeout:30000}, async t => {
  const root = await mkdtemp(join(tmpdir(),'pupu-wx-'));
  const requests = [], replies = [], downloads = [];
  const data = new Map();
  const parts = [];
  for (const name of ['p.png','board.xlsx','notes.docx','document.pdf','a.txt','broken.pdf']) {
    const bytes = name === 'p.png' ? Buffer.from(png,'base64') : name === 'a.txt' ? Buffer.from('text fixture') :
      name === 'broken.pdf' ? Buffer.from('%PDF-broken') : await readFile(new URL('./fixtures/linux/'+name,import.meta.url));
    const key = randomBytes(16);
    const cipher = createCipheriv('aes-128-ecb',key,null);
    data.set(name,Buffer.concat([cipher.update(bytes),cipher.final()]));
    const media = {full_url:'https://novac2c.cdn.weixin.qq.com/c2c/download?x='+name};
    if (name === 'p.png') parts.push({type:2,image_item:{aeskey:key.toString('hex'),media}});
    else parts.push(file(name,{...media,aes_key:Buffer.from(key.toString('hex')).toString('base64')}));
  }
  const msg = (id,items) => ({message_type:1,message_id:id,from_user_id:'owner',context_token:id,item_list:items});
  const photo = msg('photo',parts.slice(0,1));
  const msgs = [{...photo,from_user_id:'unknown'},photo,photo,msg('docs',parts.slice(1,5)),
    msg('ask',[{type:1,text_item:{text:'第二个工作表呢？'}}]),msg('bad',parts.slice(5)),
    msg('expired',[image({encrypt_query_param:'expired'})])];
  const server = createServer(async(req,res)=>{
    const url = new URL(req.url,'http://localhost');
    if (url.pathname === '/c2c/download') {
      const name = url.searchParams.get('x');
      downloads.push(name);
      res.writeHead(data.has(name) ? 200 : 404); res.end(data.get(name)); return;
    }
    if (url.pathname.endsWith('/get_bot_qrcode')) {
      res.end(JSON.stringify({qrcode:'fixture-token', qrcode_img_content:'https://example.org/qr'}));return;
    }
    if (url.pathname.endsWith('/get_qrcode_status')) {
      res.end(JSON.stringify(url.searchParams.get('verify_code')==='1234'
        ? {status:'confirmed',ilink_user_id:'owner',bot_token:'private-test-token',ilink_bot_id:'bot'}
        : {status:'need_verifycode'}));return;
    }
    let raw=''; for await(const part of req) raw+=part;
    const body = JSON.parse(raw);
    if (url.pathname.endsWith('/getupdates')) {
      if (body.get_updates_buf) return;
      res.end(JSON.stringify({get_updates_buf:'done',msgs})); return;
    }
    if (url.pathname.endsWith('/sendmessage')) {
      replies.push(body.msg.item_list[0].text_item.text);
      res.end('{}'); return;
    }
    requests.push(body.messages);
    const delta={role:'assistant',content:'fixture reply'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  if (desktop) await writeFile(join(root,'model.json'),JSON.stringify({provider:'pupu-custom',model:'fixture',baseUrl:base+'/v1'}));
  else await writeFile(join(root,'linux-weixin.json'),JSON.stringify({owner:'owner',botId:'bot',secret:'fixture',chatKey:'wx-test',enabled:true}));
  const preload = 'const real=globalThis.fetch; globalThis.fetch=(input,init)=>{const u=new URL(input.url || input);return real(u.hostname.endsWith(".weixin.qq.com") ? '+JSON.stringify(base)+'+u.pathname+u.search : input,init)}';
  const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'server.mjs',desktop ? root : '--headless'],{
    cwd:new URL('../',import.meta.url), env:{PATH:process.env.PATH,HOME:root,PUPU_DATA_DIR:root,PUPU_MODEL:'fixture',PUPU_API_KEY:'fixture',PUPU_REMOTE_PORT:'0',PUPU_BASE_URL:base+'/v1'}});
  let logs=''; child.stderr.on('data',chunk=>logs+=chunk);
  t.after(async()=>{
    if (child.exitCode===null && !child.signalCode) {const done=once(child,'exit'); child.kill(); await done;}
    server.closeAllConnections(); server.close(); await rm(root,{recursive:true,force:true});
  });
  let rpc;
  if (desktop) {
    let sequence=0;
    const pending=new Map();
    createInterface({input:child.stdout}).on('line',line=>{
      const event=JSON.parse(line);
      assert.ok(!line.includes('private-test-token'));
      if (event.hostId) child.stdin.write(JSON.stringify({hostId:event.hostId,value:true})+'\n');
      pending.get(event.id)?.(event);
    });
    rpc=(method,args={})=>new Promise((resolve,reject)=>{
      const id=++sequence;
      pending.set(id,event=>{pending.delete(id);event.error ? reject(Error(event.error)) : resolve(event.result);});
      child.stdin.write(JSON.stringify({method,id,...args})+'\n');
    });
    await rpc('init',{apiKey:'fixture'});
    const {ticket,image}=await rpc('channel_weixin',{action:'qr'});
    assert.match(image,/^data:image\/png;base64,/);
    await assert.rejects(rpc('channel_weixin',{action:'poll',ticket:'foreign'}),/EXPIRED/);
    assert.equal((await rpc('channel_weixin',{action:'poll',ticket})).status,'need_verifycode');
    assert.equal((await rpc('channel_weixin',{action:'poll',ticket,verification:'1234'})).status,'ok');
  }
  for(let n=0;n<240 && replies.length<5 && child.exitCode===null;n++) await delay(50);
  assert.equal(replies.length,5,JSON.stringify({logs,replies,downloads}));
  assert.equal(downloads.length,7);
  assert.equal(requests.length,3,JSON.stringify(replies));
  assert.ok(JSON.stringify(requests[0]).includes(png));
  for (const token of ['候选公司','中文案例','测试正文','IMPORTANT_BODY','text fixture','第二个工作表呢？'])
    assert.ok(JSON.stringify(requests[2]).includes(token),token);
  assert.match(replies[3],/PDF|损坏/);
  assert.match(replies[4],/下载失败/);
  if (desktop) {
    const state=async()=> (await rpc('channel_state')).channels.find(c=>c.channelId==='weixin');
    assert.equal((await state()).status,'online');
    assert.equal((await state()).owner,undefined);
    await rpc('channel_weixin',{action:'disconnect'});
    assert.equal((await state()).status,'disabled');
    await rpc('channel_weixin',{action:'resume'});
    assert.equal((await state()).enabled,true);
    await rpc('channel_weixin',{action:'forget'});
    assert.equal((await state()).configured,false);
    await assert.rejects(readFile(join(root,'channel-weixin.json')), {code:'ENOENT'});
  }
});
