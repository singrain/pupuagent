// PUBLIC local protocol fixture. It never starts Codex or calls a model.
import { createInterface } from 'node:readline';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);
 if(r.method==='initialize')send({id:r.id,result:{userAgent:'PUBLIC_FIXTURE'}});
 if(r.method==='thread/start'||r.method==='thread/resume')send({id:r.id,result:{thread:{id:'PUBLIC_THREAD'}}});
 if(r.method==='turn/start'){
  send({method:'item/completed',params:{threadId:'PUBLIC_THREAD',turnId:'PUBLIC_TURN',item:{id:'final',type:'agentMessage',phase:'final_answer',text:'我是 Codex。PUBLIC_CHILD_RESULT'}}});
  send({method:'turn/completed',params:{threadId:'PUBLIC_THREAD',turn:{id:'PUBLIC_TURN',status:'completed',items:[]}}});
  send({id:r.id,result:{turn:{id:'PUBLIC_TURN'}}});
 }
});
