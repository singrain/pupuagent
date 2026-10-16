import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CodexOutbox } from '../codex-outbox.mjs';
import { SessionHistory } from '../history.mjs';
const thread = '91678bf0-d97c-56e0-82aa-e399cd62e4fa';
const other = '83c47130-39d0-5807-9dd9-4177f5ea70e0';
async function area(t) {
 const root=await mkdtemp(join(tmpdir(),'pupu-outbox-'));t.after(()=>rm(root,{recursive:true,force:true}));return root;
}
test('Pupu reverse callback pins both sessions, forces identity and deduplicates concurrent sends', async t=>{
 const root=await area(t),outbox=new CodexOutbox(root);
 await assert.rejects(outbox.enqueue('session-one',{request_id:'before-bind',message:'test'}));
 await outbox.bind(thread,'session-one');
 const args={request_id:'one',message:'review ready'};
 await assert.rejects(outbox.enqueue('session-two',args),/SESSION_NOT_BOUND/);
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
 await run('ack-codex','--thread',thread,'--request-id','via-tool');
 assert.deepEqual(await run('codex-inbox','--thread',thread),[]);
 assert.equal((await history.list()).activeId,session.id);assert.equal((await history.list()).items.length,1);
 await assert.rejects(run('codex-inbox','--thread',other));
 await assert.rejects(run('codex-inbox','--thread',thread,'--extra','x'));
});
