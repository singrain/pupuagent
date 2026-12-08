import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CodexOutbox } from '../channels/codex-outbox.mjs';
import { SessionHistory } from '../store/history.mjs';
const thread = '91678bf0-d97c-56e0-82aa-e399cd62e4fa';
const other = '83c47130-39d0-5807-9dd9-4177f5ea70e0';
async function area(t) {
 const root=await mkdtemp(join(tmpdir(),'pupu-outbox-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;
}
test('Pupu reverse callback pins the destination, forces identity and deduplicates concurrent sends', async t=>{
 const root=await area(t),outbox=new CodexOutbox(root);
 await assert.rejects(outbox.enqueue('session-one',{request_id:'before-bind',message:'test'}));
 await outbox.bind(thread,'session-one');
 const args={request_id:'one',message:'review ready'};
 await assert.rejects(outbox.enqueue('../bad-source',args),/INVALID_SOURCE/);
 await assert.rejects(outbox.enqueue('session-one',{...args,request_id:'../escape'}),/INVALID_REQUEST_ID/);
 await Promise.all(Array.from({length:5},()=>outbox.enqueue('session-one',args)));
 await assert.rejects(outbox.enqueue('session-one',{...args,message:'changed'}),/REQUEST_ID_CONFLICT/);
 await assert.rejects(outbox.pending(other),/THREAD_NOT_BOUND/);
 const pending=await outbox.pending(thread);
 assert.equal(pending.length,1);assert.equal(pending[0].sender,'Pupu');
 assert.equal(pending[0].message,'我是 Pupu。\nreview ready');
 assert.equal(pending[0].sessionId,'session-one');assert.equal(pending[0].threadId,thread);
 await writeFile(outbox.path('malformed'),'{bad');
 assert.equal((await outbox.pending(thread)).length,1);
 await assert.rejects(outbox.ack(other,'one'),/THREAD_NOT_BOUND/);
 await outbox.ack(thread,'one');await outbox.ack(thread,'one');
 assert.deepEqual(await outbox.pending(thread),[]);
 assert.equal((await outbox.read(outbox.path('one'))).status,'received');
 // Process restart retains the receipt; receipt does not revert to queued.
 assert.deepEqual(await new CodexOutbox(root).pending(thread),[]);
});
test('host CLI binding, inbox and acknowledgement preserve original sessions and validate arguments',async t=>{
 const root=await area(t),history=new SessionHistory(root),session=await history.create();
 const cli=fileURLToPath(new URL('../../scripts/pupu-cli.mjs',import.meta.url));
 const run=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[cli,...args,'--data-root',root])).stdout);
 await assert.rejects(run('bind-codex','--thread',thread,'--session','missing'));
 await run('bind-codex','--thread',thread,'--session',session.id);
 const outbox=new CodexOutbox(root);
 const result=await outbox.tools(session.id)[0].execute('tool-call',{request_id:'via-tool',message:'done'});
 assert.equal(JSON.parse(result.content[0].text).status,'queued');
 assert.equal((await run('codex-inbox','--thread',thread))[0].sender,'Pupu');
 assert.equal((await run('codex-status','via-tool')).status,'queued');
 await run('ack-codex','--thread',thread,'--request-id','via-tool');
 assert.equal((await run('codex-status','via-tool')).status,'received');
 assert.deepEqual(await run('codex-inbox','--thread',thread),[]);
 assert.equal((await history.list()).activeId,session.id);assert.equal((await history.list()).items.length,1);
 await assert.rejects(run('codex-inbox','--thread',other));
 await assert.rejects(run('codex-inbox','--thread',thread,'--extra','x'));
});

test('other source sessions and scheduled tasks retain a pinned destination and their true origin',async t=>{
 const root=await area(t),outbox=new CodexOutbox(root);await outbox.bind(thread,'bound-chat');
 const args={request_id:'scheduled-origin',message:'fixture notification',threadId:other,sessionId:'forged'};
 await outbox.tools('task-session',{taskId:'task-one'})[0].execute('call',args);
 const receipt=(await outbox.pending(thread))[0];
 assert.equal(receipt.threadId,thread);assert.equal(receipt.sessionId,'bound-chat');
 assert.equal(receipt.sourceSessionId,'task-session');assert.equal(receipt.taskId,'task-one');
 await outbox.enqueue('other-chat',{request_id:'other-origin',message:'other fixture'});
 assert.equal((await outbox.read(outbox.path('other-origin'))).sourceSessionId,'other-chat');
 await assert.rejects(outbox.enqueue('unrelated',{request_id:'scheduled-origin',message:'fixture notification'},{taskId:'task-one'}),/REQUEST_ID_CONFLICT/);
 await outbox.tools('task-session',{taskId:'task-one'})[0].execute('again',args);
 assert.equal((await outbox.pending(thread)).length,2);
 assert.equal((await outbox.route()).sessionId,'bound-chat');
});

test('notification status distinguishes an unavailable receiver from receipt and never exposes a message',async t=>{
 const root=await area(t),outbox=new CodexOutbox(root);await outbox.bind(thread,'bound-chat');
 const args={request_id:'diagnostic',message:'private fixture'};await outbox.enqueue('bound-chat',args);
 const {mkdir}=await import('node:fs/promises');const directory=join(root,'codex-callback/requests/.delivery');await mkdir(directory);
 const path=join(directory,'diagnostic.json');
 await writeFile(path,JSON.stringify({id:'diagnostic',threadId:thread,sessionId:'bound-chat',status:'waiting-receiver',retryable:true,at:'fixture',message:'must not leak'}));
 const tool=outbox.tools('bound-chat').find(t=>t.name==='codex_delivery_status');
 let status=JSON.parse((await tool.execute('read',{request_id:'diagnostic'})).content[0].text);
 assert.equal(status.status,'queued');assert.equal(status.delivery.status,'waiting-receiver');assert.equal(status.delivery.retryable,true);
 assert.equal(status.message,undefined);assert.equal(status.delivery.message,undefined);
 assert.deepEqual(await outbox.enqueue('bound-chat',args),status);
 await outbox.ack(thread,'diagnostic');status=await outbox.deliveryStatus('diagnostic');
 assert.deepEqual(status,{id:'diagnostic',status:'received',sender:'Pupu'});
 await outbox.bind(other,'different');await assert.rejects(outbox.deliveryStatus('diagnostic'),/THREAD_NOT_BOUND/);
});
