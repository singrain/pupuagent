const $ = s => document.querySelector(s);
const dialog = $('dialog'), form = $('form');
let locale = localStorage.getItem('pupu.uiLanguage') || navigator.language || 'zh-Hans';
if (/^zh/i.test(locale)) locale = /Hant|TW|HK|MO/i.test(locale) ? 'zh-Hant':'zh-Hans';
else locale = locale.split('-')[0];
document.documentElement.lang=locale;
const messages = await (await fetch('/localization.json')).json();
const tr = s => locale==='zh-Hans' ? s : messages[s]?.[locale] || messages[s]?.en || s;
let data, csrf='', current, loading=false, noticeTimer;
const node = (tag,label='',cls='')=>{
  const el=document.createElement(tag);
  el.textContent=label; el.className=cls;
  return el;
};
const btn = (label,fn,cls='')=>{
  const el=node('button',label,cls);
  el.type='button'; el.onclick=fn;
  return el;
};
function notify(message) {
  const box=$('#notice');
  box.hidden=false; box.textContent=message;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>box.hidden=true,4500);
}
function modal(title,description,ok,submit) {
  form.replaceChildren(node('h2',title),node('p',description));
  const error=node('p','','error');
  const menu=node('menu');
  menu.append(btn(tr('取消'),()=>dialog.close()));
  const save=node('button',ok,'primary');
  if(ok) menu.append(save);
  form.append(error,menu);
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!submit || save.disabled) return;
    save.disabled=true;
    try { if(await submit()) dialog.close(); }
    catch { error.textContent=tr('操作失败，请检查连接、邀请码或卡片版本。'); }
    finally { save.disabled=false; }
  };
  dialog.showModal();
  return (label,kind='text',value='',max=48)=>{
    const wrap=node('label',label), input=node(kind==='area'?'textarea':'input');
    if(kind==='check') { input.type='checkbox'; input.checked=!!value; wrap.prepend(input); }
    else { input.maxLength=max; input.value=value; input.required=true; input.autocomplete='off'; wrap.append(input); }
    error.before(wrap);
    return input;
  };
}
async function api(action,args={}) {
  const r=await fetch('/api/boards',{method:'POST',headers:{'Content-Type':'application/json','X-Pupu-CSRF':csrf},
    body:JSON.stringify({action,...args})});
  if(!r.ok) throw Error();
  return r.json();
}
async function change(action,args={}) {
  if(loading) return false;
  loading=true;
  try {
    const next=await api(action,args);
    if(action==='create'||action==='join') current=next.boards.at(-1).id;
    data=next; render();
    return true;
  } finally {loading=false;}
}
function perform(fn) {
  return async()=>{try { await fn(); } catch { notify(tr('操作失败，请检查连接、邀请码或卡片版本。')); }};
}
function settings() {
  const field=modal(tr('连接设置'),tr('开启后允许局域网同步。跨网使用临时隧道，不授予远程控制权限。'),tr('保存'),()=>
    change('settings',{enabled:enabled.checked,internet:internet.checked}));
  const enabled=field(tr('开启协作'),'check',data.enabled);
  const internet=field(tr('Cloudflare 跨网同步'),'check',data.internet);
  enabled.onchange=()=>{internet.disabled=!enabled.checked; if(!enabled.checked) internet.checked=false;};
  enabled.onchange();
  if(data.url) field(tr('本机协作地址'),'text',data.url,200).readOnly=true;
}
function create(join) {
  if(join && !data.enabled) return settings();
  const field=modal(join?tr('加入看板'):tr('新建看板'),join?tr('只接受可信同事的邀请。请当面或通过其他渠道核对确认码。'):tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。'),
    join?tr('申请加入'):tr('创建'),()=>change(join?'join':'create',{name:name.value,[join?'invitation':'title']:value.value}));
  const name=field(tr('我的显示名'));
  const value=join?field(tr('邀请码'),'area','',4096):field(tr('看板名称'),'text','',80);
  name.focus();
}
function edit(b,old,reply) {
  const field=modal(old?tr('编辑'):reply?tr('回复'):tr('写卡片'),reply?.body.slice(0,150)||tr('双方可见。只有作者能修改自己的卡片。'),tr('保存'),
    ()=>change('write',{id:b.id,body:body.value,pin:pin.checked,edit:old?.id,reply:reply?.id,rev:b.mine.rev}));
  const body=field(tr('内容'),'area',old?.body||'',3000);
  const pin=field(tr('置顶'),'check',old?.pin);
  body.focus();
}
async function invite(b) {
  if(!data.enabled) return settings();
  if(!data.url && !data.lan) return notify(tr('暂无可用地址，请检查局域网或开启跨网同步。'));
  if(!await change('invite',{id:b.id})) return;
  const field=modal(tr('邀请'),tr('邀请码有效期 10 分钟。确认关联后，对方将获得本看板的全部卡片。'),'',null);
  const code=field(tr('邀请码'),'area',data.invitation,4096);
  code.readOnly=true; code.select();
  $('menu').append(btn(tr('复制'),async()=>{
    code.select();
    try { await navigator.clipboard.writeText(code.value); dialog.close(); notify(tr('已复制')); } catch { code.focus(); }
  },'primary'));
}
function manage(b) {
  const linked=b.state==='linked', removable=!linked;
  const field=modal(tr('看板设置'),b.title,tr('保存'),async()=>{
    if(route?.value.trim() && !await change('route',{id:b.id,url:route.value.trim()})) return false;
    return linked?change('agent',{id:b.id,enabled:allow.checked}):true;
  });
  const allow=linked && field(tr('允许本机 Pupu 阅读并起草留言'),'check',b.agent);
  if(linked) $('menu').before(node('p',tr('阅读会将内容提供给当前模型。草稿经你确认后才共享。')));
  let route;
  if(data.internet && (linked || b.state==='joining')) {
    route=field(tr('更新对方的临时地址'),'text','',200);
    route.required=false; route.placeholder='https://…trycloudflare.com';
  }
  $('menu').prepend(btn(removable?tr('删除'):tr('解除关联'),perform(async()=>{
    if(confirm(removable?tr('删除本地看板？'):tr('停止同步并保留双方已有副本？')) && await change(removable?'remove':'unlink',{id:b.id})) dialog.close();
  }),'danger'));
}
function state(b) {
  if(b.state==='archived') return tr('已解除关联');
  if(b.candidate && b.expires>Date.now()) return tr('等待确认');
  if(b.state==='local') return tr('仅本机');
  if(b.state==='joining') return b.expires<Date.now()?tr('邀请已过期'):tr('等待确认');
  if(!data.enabled) return tr('同步已暂停');
  if(!b.last || Date.now()-b.last>40000) return tr('等待重连');
  return b.ack===b.mine.rev?tr('已同步'):tr('同步中');
}
function render() {
  const b=data.boards.find(x=>x.id===current)||data.boards[0];
  current=b?.id;
  $('#status').textContent=!data.enabled?tr('同步已暂停'):[data.lan?tr('局域网'):'',data.url?'Cloudflare':data.internet?'Cloudflare · '+tr('等待重连'):''].filter(Boolean).join(' + ')||tr('等待重连');
  const main=$('main');
  $('nav').replaceChildren(...data.boards.map(item=>{
    const button=btn('',()=>{current=item.id; render();},current===item.id?'active':'');
    button.append(node('span',item.title),node('small',state(item)));
    return button;
  }));
  main.replaceChildren();
  if(!b) {
    const box=node('div','','empty');
    box.append(node('h1',tr('共享看板')),node('p',tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。')),btn(tr('新建看板'),()=>create(false),'primary'));
    main.append(box);return;
  }
  const row=node('div','','row'), id=b.id;
  row.append(node('h1',b.title));
  if(b.state==='local') row.append(btn(tr('邀请'),perform(()=>invite(b))));
  if(b.state!=='archived') row.append(btn(tr('写卡片'),()=>edit(b),'primary'));
  row.append(btn(tr('看板设置'),()=>manage(b)));
  main.append(row,node('p',[b.name,b.peer,state(b),b.last?new Date(b.last).toLocaleString():null].filter(Boolean).join('  ·  ')));
  if((b.candidate && b.expires>Date.now()) || b.state==='joining') {
    const box=node('section');
    box.append(node('strong',(b.candidate||b.peer)+' · '+tr('确认码')+' '+b.code),node('p',tr('只接受可信同事的邀请。请当面或通过其他渠道核对确认码。')));
    if(b.candidate) box.append(btn(tr('核对一致，允许加入'),perform(()=>change('accept',{id,code:b.code})),'primary'),
      btn(tr('拒绝'),perform(()=>change('reject',{id}))));
    main.append(box);
  } else if(b.state==='local' && b.expires>Date.now()) {
    main.append(btn(tr('撤销邀请'),perform(()=>change('reject',{id}))));
  }
  for(const draft of b.drafts) {
    const box=node('section');
    box.append(node('strong',tr('Pupu 草稿')),node('p',draft.body),
      btn(tr('确认发布'),perform(()=>change('publish',{id,draft:draft.id})),'primary'),
      btn(tr('丢弃'),perform(()=>change('discard',{id,draft:draft.id}))));
    main.append(box);
  }
  const cards=[...b.mine.cards,...b.other.cards].sort((x,y)=>Number(y.pin)-Number(x.pin)||y.at-x.at||x.id.localeCompare(y.id));
  if(!cards.length) main.append(node('p',tr('写下团队共识、安全边界，或一个待讨论的问题。')));
  for(const c of cards) {
    const mine=b.mine.cards.includes(c);
    const box=node('article','',c.pin?'pinned':''),meta=node('div','','meta');
    meta.append(node('strong',(mine?b.name:b.peer)+(c.agent?' · Pupu':'')),node('time',new Date(c.at).toLocaleString()));
    if(c.pin) meta.append(node('span',tr('置顶')));
    if(b.state!=='archived') {
      if(mine && !c.agent) meta.append(btn(tr('编辑'),()=>edit(b,c)));
      meta.append(btn(tr('回复'),()=>edit(b,null,c)));
    }
    box.append(meta);
    const parent=c.reply && cards.find(x=>x.id===c.reply);
    if(parent) box.append(node('blockquote',parent.body.slice(0,140)));
    box.append(node('div',c.body,'body'));
    main.append(box);
  }
}
document.title=$('#title').textContent=tr('共享看板');
for(const [id,label,fn] of [['create',tr('新建看板'),()=>create(false)],['join',tr('加入看板'),()=>create(true)],['network',tr('连接设置'),settings]]) {
  $( '#' + id ).textContent=label;
  $( '#' + id ).onclick=()=>data && fn();
}
async function refresh() {
  if(loading || dialog.open) return;
  try {
    if(document.documentElement.dataset.host==='linux' && !csrf) csrf=(await (await fetch('/api/boards')).json()).csrf;
    const next=await api('list');
    if(!loading && !dialog.open && JSON.stringify(next)!==JSON.stringify(data)) { data=next; render(); }
  } catch { notify(tr('操作失败，请检查连接、邀请码或卡片版本。')); }
}
await refresh();
setInterval(refresh,3000);
