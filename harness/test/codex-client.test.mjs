import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { CodexClient, finalAnswer } from '../channels/codex-client.mjs';
function fixture({approve=true}={}){
 const sent=[],approvals=[];const process=new EventEmitter();process.stdout=new PassThrough();process.stderr=new PassThrough();process.kill=()=>{};
 process.stdin=new Writable({write(chunk,_encoding,cb){const request=JSON.parse(chunk.toString());sent.push(request);if(request.method==='initialize')queueMicrotask(()=>process.stdout.write(JSON.stringify({id:request.id,result:{userAgent:'PUBLIC'}})+'\n'));cb();}});
 const client=new CodexClient('/PUBLIC/codex','/PUBLIC',{spawnProcess:()=>process,approval:async value=>{approvals.push(value);return approve;}});
 const receive=value=>client.receive(JSON.stringify(value));return{client,sent,approvals,receive};
}
test('official handshake, streamed final items and terminal notification before admission response preserve the final answer only',async t=>{
 const f=fixture();t.after(()=>f.client.close());await f.client.connect();assert.equal(f.sent[0].method,'initialize');assert.equal(f.sent[1].method,'initialized');
 await f.receive({method:'item/completed',params:{turnId:'turn',item:{id:'comment',type:'agentMessage',phase:'commentary',text:'PUBLIC_PROGRESS'}}});
 await f.receive({method:'item/completed',params:{turnId:'turn',item:{id:'final',type:'agentMessage',phase:'final_answer',text:'PUBLIC_FINAL'}}});
 await f.receive({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed',items:[]}}});
 const turn=await f.client.waitTurn('thread','turn');assert.equal(finalAnswer(turn),'PUBLIC_FINAL');
});
test('command and file changes require host approval, rejection cancels and never grants session-wide permission',async t=>{
 const f=fixture({approve:false});t.after(()=>f.client.close());await f.client.connect();
 await f.receive({method:'item/started',params:{turnId:'turn',item:{id:'file',type:'fileChange',changes:[{path:'/PUBLIC/file',diff:'PUBLIC_DIFF'}]}}});
 await f.receive({id:5,method:'item/fileChange/requestApproval',params:{itemId:'file',threadId:'thread',turnId:'turn'}});
 assert.equal(f.approvals[0].item.changes[0].diff,'PUBLIC_DIFF');assert.deepEqual(f.sent.at(-1),{id:5,result:{decision:'cancel'}});
 await f.receive({id:6,method:'item/commandExecution/requestApproval',params:{itemId:'cmd',command:'PUBLIC_COMMAND'}});assert.equal(f.sent.at(-1).result.decision,'cancel');
});
test('unsupported interactive requests fail explicitly rather than fabricating user answers or auto-approving',async t=>{
 const f=fixture();t.after(()=>f.client.close());await f.client.connect();let needsInput;
 f.client.on('needsInput',value=>needsInput=value);
 await f.receive({id:7,method:'item/tool/requestUserInput',params:{threadId:'thread',questions:[{question:'PUBLIC'}]}});
 assert.equal(f.sent.at(-1).error.code,-32601);assert.equal(f.approvals.length,0);assert.equal(needsInput.threadId,'thread');
});
test('transport exit rejects pending requests and waiting turns, without duplicate sends',async t=>{
 const f=fixture();t.after(()=>f.client.close());await f.client.connect();
 const pending=f.client.request('thread/read',{threadId:'PUBLIC'});const rejected=assert.rejects(pending,/DISCONNECTED/);
 const waiting=f.client.waitTurn('PUBLIC','turn');const stopped=assert.rejects(waiting,/DISCONNECTED/);
 f.client.fail(Error('CODEX_DISCONNECTED'));await Promise.all([rejected,stopped]);assert.equal(f.sent.filter(s=>s.method==='thread/read').length,1);
});

test('real child process stdio carries the official protocol and preserves completion arriving before turn/start response',async t=>{
 const {spawn}=await import('node:child_process');const {fileURLToPath}=await import('node:url');
 const client=new CodexClient(process.execPath,process.cwd(),{spawnProcess:(binary,_args,options)=>spawn(binary,[fileURLToPath(new URL('./fixtures/codex-app-server.mjs',import.meta.url))],options)});
 t.after(()=>client.close());await client.connect();const thread=await client.request('thread/start',{cwd:process.cwd(),sandbox:'read-only',approvalPolicy:'on-request'});
 const start=await client.request('turn/start',{threadId:thread.thread.id,input:[{type:'text',text:'PUBLIC_ONLY'}]});
 const result=await client.waitTurn(thread.thread.id,start.turn.id);assert.equal(result.status,'completed');assert.equal(finalAnswer(result),'我是 Codex。PUBLIC_CHILD_RESULT');
});
