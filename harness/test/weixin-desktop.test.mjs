import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';

test('Mac startup restores only its own Weixin, leaves WeCom alone, and respects a saved disconnect', {timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pupu-desktop-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'model.json'),JSON.stringify({provider:'pupu-custom',model:'fixture',baseUrl:'http://127.0.0.1:1/v1'}));
  const profile={owner:'fixture-owner',botId:'fixture-bot',secret:'fixture-secret',enabled:true,chatKey:'single:fixture'};
  await writeFile(join(dir,'channel-weixin.json'),JSON.stringify(profile),{mode:0o600});
  await writeFile(join(dir,'linux-wecom.json'),JSON.stringify(profile));
  const preload = `globalThis.fetch=async(url,opts)=>{
    if(!String(url).endsWith('/getupdates') || opts.headers.Authorization !== 'Bearer fixture-secret') throw Error('Unexpected request');
    if(JSON.parse(opts.body).get_updates_buf) return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason)));
    return Response.json({get_updates_buf:'ok',msgs:[]})};
  `;
  for(const connected of [true,false]){
    const child=spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'server.mjs',dir],{cwd:process.env.PUPU_TEST_HARNESS || new URL('../',import.meta.url),env:{HOME:dir,PATH:process.env.PATH,PUPU_REMOTE_PORT:'0'}});
    let seq=0;
    const pending=new Map();
    createInterface({input:child.stdout}).on('line',line=>{
      assert.doesNotMatch(line,/fixture-secret|fixture-owner|fixture-bot/m);
      const evt=JSON.parse(line);
      if(evt.hostId)child.stdin.write(JSON.stringify({hostId:evt.hostId,value:true})+'\n');
      pending.get(evt.id)?.(evt);
    });
    const rpc=(method,body={})=>new Promise((resolve,reject)=>{
      const id=++seq;
      pending.set(id,evt=>{pending.delete(id);evt.error?reject(Error(evt.error)):resolve(evt.result);});
      child.stdin.write(JSON.stringify({method,id,...body})+'\n');
    });
    try {
      await rpc('init',{apiKey:'fixture'});
      let channels;
      for(let i=0;i<50;i++){
        channels=(await rpc('channel_state')).channels;
        if(channels.find(c=>c.channelId==='weixin').status!=='connecting')break;
        await delay(30);
      }
      const wx=channels.find(c=>c.channelId==='weixin');
      assert.equal(wx.configured,true);
      assert.equal(wx.status,connected?'online':'disabled');
      assert.equal(channels.find(c=>c.channelId==='wecom').configured,false);
      if(connected)await rpc('channel_weixin',{action:'disconnect'});
    } finally {
      if(child.exitCode===null){const finished=once(child,'exit');child.stdin.end();await finished;}
    }
  }
});
