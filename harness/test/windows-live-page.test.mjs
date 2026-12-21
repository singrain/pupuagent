import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';

// Exercise the actual capture script with a fake display and loopback receiver.
const page = await readFile(new URL('../../lib/agent/windows_live.dart',import.meta.url),'utf8');
const script = page.split('<script>')[1].split('</script>')[0].replace(/\$\{jsonEncode\(tr\('[^']+'\)\)\}/g,'"label"');

function browser() {
  const events = [], nodes = {};
  const track = {stop:()=>events.push('stop')};
  const stream = {getTracks:()=>[track],getVideoTracks:()=>[track]};
  nodes.video = {videoWidth:1920,videoHeight:1080,play:async()=>{}};
  let tick, encode;
  const window = {};
  runInNewContext(script,{
    window,history:{replaceState(){}},location:{hash:'#fixture'},
    navigator:{mediaDevices:{getDisplayMedia:async()=>stream}},
    document:{querySelector:id=>nodes[id]??={},createElement:()=>({
      getContext:()=>({drawImage:()=>events.push('draw')}),toBlob:fn=>{encode=fn;},
    })},
    fetch:async(path,options)=>{
      assert.equal(options.headers['X-Pupu'],'fixture');
      events.push(path);
      return {ok:true};
    },
    AbortSignal,setInterval:fn=>{tick=fn;},clearInterval(){},setTimeout(){},
  });
  return {nodes,track,events,window,tick,finish:()=>encode('jpeg')};
}

test('Live stop discards a preview still being encoded and stops future captures',async()=>{
  const {nodes,events,tick,finish,track}=browser();
  await nodes['#choose'].onclick();
  nodes['#share'].onclick();
  finish();
  await setImmediate();
  const next=tick();
  await setImmediate();
  track.onended();
  finish();
  await next;
  await tick();
  assert.deepEqual(events,['draw','/preview','/active','draw','stop','/stop']);
});

test('One-shot capture stops the display before sending a single draft',async()=>{
  const {nodes,events,tick,finish}=browser();
  await nodes['#choose'].onclick();
  const capture=nodes['#take'].onclick();
  finish();
  await capture;
  await tick();
  assert.deepEqual(events,['draw','stop','/frame']);
});
