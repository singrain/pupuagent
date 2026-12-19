import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../remote/remote-web/space-actions.js',import.meta.url),'utf8');

function fixture() {
  const posted = [], listeners = [], navigator = {};
  class Anchor {
    constructor(href,download=null) { this.href = href; this.download = download; }
    matches() { return true; }
    hasAttribute(key) { return this[key] != null; }
    getAttribute(key) { return this[key]; }
    click() {}
  }
  const window = {fetch, addEventListener(type,fn) { if (type === 'click') listeners.push(fn); }};
  const install = vm.runInNewContext(source,{window,navigator,HTMLAnchorElement:Anchor,URL,DOMException,setTimeout:()=>{}});
  let complete;
  const runTask = install(data=>posted.push(data),new URL('pupu-space://demo/sub/index.html'),
    url=>posted.push({type:'page',url:url.href}),null,fn=>{complete=fn;});
  function click(anchor,handler, trusted=true) {
    const event = {type:'click',eventPhase:1,isTrusted:trusted,composedPath:()=>[anchor],preventDefault(){}};
    listeners[0](event);
    handler?.();
    listeners[1](event);
    event.eventPhase = 0;
  }
  return {runTask,window,posted,Anchor,click,complete,clipboard:navigator.clipboard};
}

test('external actions require a real gesture and consume it only once',async()=>{
  const {window,posted,Anchor,click,clipboard} = fixture();
  window.open('https://example.org');
  click(new Anchor('https://example.org'),null,false);
  new Anchor('data:text/plain,x','test.txt').click();
  await assert.rejects(clipboard.writeText('silent'),{name:'NotAllowedError'});
  assert.equal(posted.length,0);
  click(null,()=>{
    window.open('https://example.org/user');
    window.open('https://example.org/extra');
  });
  click(new Anchor('../summary.html?tab=one#chart'));
  assert.deepEqual(posted.map(item=>item.url),['https://example.org/user','pupu-space://demo/summary.html?tab=one#chart']);
});

test('unsafe links cannot leave a space and local downloads use a filename only',()=>{
  const {posted,Anchor,click} = fixture();
  for (const href of ['javascript:alert(1)','file:///tmp/a','pupu-space://other/data','https://u:p@example.org']) {
    click(new Anchor(href));
    assert.equal(posted.at(-1).type,'unavailable');
  }
  click(null,()=>new Anchor('report.csv','../report.csv').click());
  const file = posted.at(-1);
  assert.equal(file.type,'file');
  assert.equal(file.url,'pupu-space://demo/sub/report.csv');
  assert.doesNotMatch(file.name,/[\\/:]/);
});

test('clipboard results follow the host acknowledgement and do not expose reads',async()=>{
  const {click,posted,complete,clipboard} = fixture();
  assert.equal(clipboard.readText,undefined);
  for(const ok of [true,false]){
    let result;
    click(null,()=>{ result=clipboard.writeText('copy me'); });
    const request = posted.at(-1);
    assert.equal(request.type,'copy');
    complete(request.id,ok);
    if (ok) await result;
    else await assert.rejects(result,{name:'NotAllowedError'});
  }
});

test('task requests consume the same trusted gesture as other space actions',()=>{
  const {runTask,window,posted,click} = fixture();
  runTask('automatic');
  click(null,()=>runTask('synthetic'),false);
  click(null,()=>{
    runTask('daily');
    runTask('news');
    window.open('https://example.org');
  });
  assert.deepEqual(posted.map(item=>[item.type,item.taskId]),[['task','daily']]);
});

test('one-shot location and public GET use the host while local assets stay offline', async () => {
  const sent = [], navigator = {};
  const window = {fetch: async () => new Response('local'), addEventListener() {}};
  const install = vm.runInNewContext(source, {
    document:{}, window, navigator, Headers, Response, URL, DOMException, atob,
    HTMLAnchorElement:class { click() {} }, MutationObserver:class { observe() {} },
    setTimeout, clearTimeout,
  });
  let receive;
  install(action => {
    sent.push(action);
    const result = action.type === 'location' ? {error:1} :
      {mime:'application/json',base64:Buffer.from('{"value":42}').toString('base64')};
    receive({id:action.id,result});
  },new URL('https://space.invalid/'),()=>{},null,()=>{},handler=>{receive=handler;});
  assert.equal(await (await window.fetch('data.json')).text(),'local');
  for (const url of ['http://data.example.org','https://127.0.0.1','https://user@data.example.org','https://data.example.org:8443']) {
    await assert.rejects(window.fetch(url));
  }
  const url = 'https://data.example.org/a';
  for (const options of [{method:'POST'},{credentials:'include'},{headers:{Authorization:'secret'}}]) {
    await assert.rejects(window.fetch(url,options));
  }
  assert.equal(sent.length,0);
  const failure = await new Promise(resolve => navigator.geolocation.getCurrentPosition(assert.fail,resolve));
  assert.equal(failure.code,1);
  const response = await window.fetch(url + '#fragment');
  assert.equal((await response.json()).value,42);
  assert.equal(sent[1].url,url);
  assert.equal(sent[1].imageOnly,false);
});

test('camera and microphone require a fresh gesture, an affirmative decision and stop on exit',async()=>{
  let remember, receive, leave, grant = false, starts = 0;
  const track = {readyState:'live',addEventListener(){}};
  const navigator = {mediaDevices:{getUserMedia:async()=>{
    starts++;
    return {getTracks:()=>[track]};
  }}};
  const window = {fetch,addEventListener(name,callback,capture){
    if (name === 'click' && capture) remember = callback;
    if (name === 'pagehide') leave = callback;
  }};
  const install = vm.runInNewContext(source, {
    document:{},window,navigator,URL,DOMException,Event,setTimeout,clearTimeout,
    HTMLAnchorElement:class { click() {} }, MutationObserver:class { observe() {} },
    MediaStreamTrack:class { stop(){this.readyState='ended';} },
  });
  track.dispatchEvent=()=>{};
  install(action=>{
    assert.equal(action.type,'media');
    assert.equal(action.camera,true);
    assert.equal(action.microphone,true);
    receive({id:action.id,result:grant ? {ok:true} : {error:1}});
  },new URL('pupu-space://demo/'),()=>{},null,()=>{},handler=>{receive=handler;});
  const start=()=>navigator.mediaDevices.getUserMedia({video:true,audio:true});
  await assert.rejects(start(),{name:'NotAllowedError'});
  remember({type:'click',isTrusted:true,eventPhase:1});
  await assert.rejects(start(),{name:'NotAllowedError'});
  assert.equal(starts,0);
  grant=true;
  await assert.rejects(start(),{name:'NotAllowedError'});
  remember({type:'click',isTrusted:true,eventPhase:1});
  await start();
  assert.equal(starts,1);
  leave();
  assert.equal(track.readyState,'ended');
});

test('the SDK reports host support without granting access and dispatches refresh only on a click',()=>{
  function page(options) {
    const messages = [];
    let gesture;
    const window = {fetch,addEventListener(type,fn,capture) {
      if (type === 'click' && capture) gesture=fn;
    }};
    const install = vm.runInNewContext(source, {
      window,navigator:{},TextEncoder,HTMLAnchorElement:class {click() {}},URL,setTimeout:()=>{},
    });
    install(action=>messages.push(action),new URL('https://space.invalid/'),()=>{},null,()=>{},null,null,
      {spaceId:'demo',...options});
    return {api:window.pupuSpace,messages,click:()=>gesture({type:'click',isTrusted:true,eventPhase:1})};
  }
  const remote = page({persistent:false});
  assert.equal(remote.api.spaceId,'demo');
  assert.ok(Object.isFrozen(remote.api.capabilities));
  assert.equal(remote.api.capabilities.persistentStorage,false);
  assert.equal(remote.api.capabilities.runTask,false);
  assert.equal(remote.api.updateModelContext({tab:'demo'}),false);
  assert.equal(remote.api.requestRefresh(),false);
  remote.click();
  assert.equal(remote.api.runTask('daily'),false);
  assert.equal(remote.api.requestRefresh(),true);
  assert.equal(remote.api.requestRefresh(),false);
  assert.deepEqual(remote.messages.map(m=>m.type),['refresh']);
  const local = page({context:true,persistent:true,tasks:['daily']});
  assert.equal(local.api.updateModelContext({x:'大'.repeat(3000)}),false);
  assert.equal(local.api.updateModelContext([]),false);
  assert.equal(local.api.updateModelContext({tab:'news'}),true);
  assert.equal(local.messages[0].state.tab,'news');
  local.click();
  assert.equal(local.api.runTask('other'),false);
  assert.equal(local.api.runTask('daily'),true);
  assert.deepEqual(local.messages.map(m=>m.type),['context','task']);
});
