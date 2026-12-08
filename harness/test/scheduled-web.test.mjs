import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source=readFileSync(new URL('../remote/remote-web/app.js',import.meta.url),'utf8');
const slice=source.slice(source.indexOf('let scheduledRevision'),source.indexOf('async function poll()'));
test('phone scheduled approval preserves a live selection across polls and binds exact version/window',async()=>{
 class Node {constructor(tag){this.tag=tag;this.children=[];this.value='';} append(...nodes){this.children.push(...nodes);} replaceChildren(){this.children=[];}remove(){}}
 const root=new Node('root'),calls=[];
 const render=new Function('document','$','tr','api','error',slice+';return scheduledTasks;')({createElement:t=>new Node(t)},()=>root,s=>s,async(...a)=>calls.push(a),assert.fail);
 const task={id:'task',title:'PUBLIC',status:'waiting_approval',boundHere:true,approval:{id:'approval',version:'frozen',expiresAt:Date.now()+60000,detail:'PUBLIC',canTrust:true,windows:[{windowId:7,title:'one'},{windowId:8,title:'two'}]}};
 render([task]);const card=root.children[0],select=card.children.find(n=>n.tag==='select'),approve=card.children.find(n=>n.textContent==='确认这次操作');
 assert.equal(approve.disabled,true);select.value='8';select.onchange();assert.equal(approve.disabled,false);
 render([structuredClone(task)]);assert.equal(root.children[0],card);assert.equal(select.value,'8');await approve.onclick();
 assert.deepEqual(calls[0],['task',{action:'decide',decision:{taskId:'task',approvalId:'approval',version:'frozen',approved:true,trust:false,windowId:8}}]);
 task.approval={...task.approval,id:'changed',version:'new'};render([task]);assert.notEqual(root.children[0],card);
});
