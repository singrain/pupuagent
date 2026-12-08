import {test} from 'node:test';
import assert from 'node:assert/strict';
import {IPCFrames} from '../channels/codex-desktop-ipc.mjs';
function frame(value) {
 const body=Buffer.from(JSON.stringify(value)),head=Buffer.alloc(4);
 head.writeUInt32LE(body.length); return Buffer.concat([head,body]);
}
test('large real-history-sized frames preserve framing across tiny chunks and subsequent events',()=>{
 const message={type:'snapshot',text:'x'.repeat(20*1024*1024)}, bytes=frame(message);
 const decoder=new IPCFrames(),seen=[];
 const originalConcat=Buffer.concat;
 // Assembly must not copy the entire accumulated frame for each network chunk.
 Buffer.concat=()=>assert.fail('frame assembly must be linear');
 try {for(let i=0;i<bytes.length;i+=8191)decoder.accept(bytes.subarray(i,i+8191),m=>seen.push(m));}
 finally{Buffer.concat=originalConcat;}
 decoder.accept(frame({type:'idle'}),m=>seen.push(m));
 assert.equal(seen.length,2);assert.equal(seen[0].text.length,message.text.length);
 assert.equal(seen[1].type,'idle');assert.equal(decoder.body,null);assert.equal(decoder.headerUsed,0);
});
test('fragmented header, Unicode payload and multiple frames in one chunk',()=>{
 const bytes=Buffer.concat([frame({text:'你好噗噗'}),frame({status:'active'})]);
 const decoder=new IPCFrames(),seen=[];
 for(const byte of bytes)decoder.accept(Buffer.from([byte]),m=>seen.push(m));
 assert.deepEqual(seen,[{text:'你好噗噗'},{status:'active'}]);
});
test('unreasonable frame lengths are rejected before payload allocation',()=>{
 for(const size of [0,64*1024*1024+1,0xffffffff]){
  const decoder=new IPCFrames(),head=Buffer.alloc(4);head.writeUInt32LE(size);
  assert.throws(()=>decoder.accept(head,()=>assert.fail('invalid frame consumed')),/IPC_FRAME_TOO_LARGE/);
  assert.equal(decoder.body,null);
 }
});
