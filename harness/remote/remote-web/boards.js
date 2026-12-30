const $ = s => document.querySelector(s);
const dialog = $('dialog'), form = $('form');
let locale = localStorage.getItem('pupu.uiLanguage') || navigator.language || 'zh-Hans';
if (/^zh/i.test(locale)) locale = /Hant|TW|HK|MO/i.test(locale) ? 'zh-Hant':'zh-Hans';
else locale = locale.split('-')[0];
document.documentElement.lang=locale;
const messages = await (await fetch('/localization.json')).json();
const tr = (s,args=[]) => {
  let out=locale==='zh-Hans' ? s : messages[s]?.[locale] || messages[s]?.en || s;
  for(const [i,arg] of args.entries()) out=out.replaceAll(`{${i}}`,String(arg));
  return out;
};
const markdown = pupuMarkdown(tr);
function formatted(text, cls) {
  const box = document.createElement('div');
  box.className = 'markdown ' + cls;
  markdown.render(box, text);
  return box;
}
const paired = document.documentElement.dataset.paired === '1' || document.documentElement.dataset.host === 'linux';
const endpoint = paired && document.documentElement.dataset.host !== 'linux' ? '/api/boards?paired=1' : '/api/boards';
let data, csrf='', current, loading=false, noticeTimer;
const expanded=new Set();
const REPLY_PREVIEW=3;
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
const mentionWho = (b, target) => `${target.side === b.side ? 'me' : 'peer'}-${target.role}`;
const mentionName = (b, target) => {
  const base = target.side === b.side ? b.name : (b.peer || tr('对方'));
  return target.role === 'pupu' ? `${base} · Pupu` : base;
};
function mentionLine(b, mentions) {
  const list = mentions || [];
  if (!list.length) return null;
  const row = node('div','','mentions');
  for (const target of list) {
    const chip = node('span',`@${mentionName(b,target)}`,'mention' + (target.side===b.side ? ' self':''));
    chip.dataset.mentionWho = mentionWho(b,target);
    row.append(chip);
  }
  return row;
}
let highlightCard = null, highlightTimer;
function jumpToCard(b, cardId, rootId) {
  if (rootId) expanded.add(`${b.id}:${rootId}`);
  highlightCard = cardId;
  render();
  const scroll = () => {
    try { document.querySelector(`[data-card-id="${cardId}"]`)?.scrollIntoView?.({behavior:'smooth',block:'center'}); } catch {}
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll); else scroll();
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => { highlightCard = null; render(); }, 3000);
  highlightTimer?.unref?.();
}
function openMention(b, item) {
  current = b.id;
  jumpToCard(b, item.cardId, item.rootId);
  void change('read-mention',{id:b.id,key:item.key});
}
const decisionText = d => d.kind === 'approval' ? tr('{0} @ 了你的 Pupu，是否允许处理？',[d.fromName])
  : d.kind === 'limit' ? tr('{0} 已连续 @ 你的 Pupu 5 轮，是否继续？',[d.fromName])
  : tr('{0} @ 了你的 Pupu，但你的 Pupu 已暂停。',[d.fromName]);
function notify(message) {
  const box=$('#notice');
  box.hidden=false; box.textContent=message;
  clearTimeout(noticeTimer);
  noticeTimer=setTimeout(()=>box.hidden=true,4500);
}
function modal(title,description,ok,submit,okClass='primary') {
  form.replaceChildren(node('h2',title));
  if (description) form.append(node('p',description,'lede'));
  const error=node('p','','error');
  const menu=node('menu');
  menu.append(btn(tr('取消'),()=>dialog.close()));
  const save=node('button',ok,okClass);
  if(ok) menu.append(save);
  form.append(error,menu);
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!submit || save.disabled) return;
    save.disabled=true;
    try { if(await submit()) dialog.close(); }
    catch (e) { error.textContent=failureMessage(e); }
    finally { save.disabled=false; }
  };
  dialog.showModal();
  let group=null;
  const place=el=>{ if(group) group.append(el); else error.before(el); };
  const field=(label,kind='text',value='',max=48)=>{
    const wrap=node('label',label,kind==='check'?'field check':'field');
    const input=node(kind==='area'?'textarea':'input');
    if(kind==='check') { input.type='checkbox'; input.checked=!!value; wrap.prepend(input); }
    else { input.maxLength=max; input.value=value; input.required=true; input.autocomplete='off'; wrap.append(input); }
    place(wrap);
    return input;
  };
  field.section=label=>{
    group=node('section','','form-section');
    group.append(node('h3',label));
    error.before(group);
    return group;
  };
  field.note=text=>{
    const note=node('p',text,'hint');
    place(note);
    return note;
  };
  field.end=()=>{ group=null; };
  field.add=el=>{ place(el); return el; };
  return field;
}
function failureMessage(error) {
  return error?.message === 'BOARD_DENIED' ? tr('没有执行此操作的权限。') : tr('操作失败，请检查连接、邀请码或卡片版本。');
}
async function api(action,args={}) {
  const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Pupu-CSRF':csrf},
    body:JSON.stringify({action,...args})});
  if(!r.ok) { if(r.status===401 || r.status===403) { csrf=''; throw Error('BOARD_DENIED'); } throw Error(); }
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
  return async()=>{try { await fn(); } catch (e) { notify(failureMessage(e)); }};
}
function statusLine() {
  return !data.enabled?tr('同步已暂停'):[data.lan?tr('局域网'):'',data.url?'Cloudflare':data.internet?'Cloudflare · '+tr('等待重连'):''].filter(Boolean).join(' + ')||tr('等待重连');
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
  let name,value,participating;
  const field=modal(join?tr('加入看板'):tr('新建看板'),
    join?tr('只接受可信同事的邀请。请当面或通过其他渠道核对确认码。'):tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。'),
    join?tr('申请加入'):tr('创建'),()=>change(join?'join':'create',{
      name:name.value.trim(),[join?'invitation':'title']:value.value,agent:participating.checked,
    }));
  if (join && !data.internet) field.note(tr('加入时会开启局域网同步；邀请中包含跨网地址时也会开启 Cloudflare 同步。'));
  name=field(tr('我的显示名'),'text',data.defaultName||'',48);
  value=join?field(tr('邀请码'),'area','',8192):field(tr('看板名称'),'text','',80);
  participating=field(tr('我的 Pupu 参与'),'check',true);
  field.note(tr('读取双方卡片并直接发布留言；本侧 Pupu 发出的卡片无需审核。对方能否使用 Pupu 由对方决定。'));
  name.focus();
}
function edit(b,old,reply) {
  const own=old && b.mine.cards.some(c=>c.id===old.id);
  const locked=own && old.agent;
  const selected = new Set((old?.mentions||[]).map(target=>mentionWho(b,target)));
  const field=modal(old?tr('编辑'):reply?tr('回复'):tr('写卡片'),
    locked?tr('Pupu 发布的卡片不能修改内容，可以删除。')
      :reply?.body.slice(0,150)||tr('双方可见。只有作者能修改自己的卡片。'),
    locked?'':tr('保存'),
    locked?null:()=>change('write',{id:b.id,body:body.value,pin:pin.checked,edit:old?.id,reply:reply?.id,rev:b.mine.rev,mentions:[...selected]}));
  const body=field(tr('内容'),'area',old?.body||'',3000);
  if(!locked) {
    const pick=node('div','','mention-pick');
    pick.append(node('span',tr('提及'),'mention-pick-label'));
    const choices=[
      {who:'me-pupu', label:`${b.name} · Pupu`, disabled:!b.agent, title:b.agent?'':tr('本侧 Pupu 已暂停')},
      {who:'peer-human', label:b.peer||tr('对方'), disabled:!b.peer},
      {who:'peer-pupu', label:`${b.peer||tr('对方')} · Pupu`, disabled:!b.peer, title:b.peerAgent?'':tr('对方的 Pupu 已暂停')},
    ];
    for(const choice of choices) {
      const chip=btn(`@${choice.label}`,()=>{
        if(selected.has(choice.who)) selected.delete(choice.who); else selected.add(choice.who);
        chip.className='mention-choice'+(selected.has(choice.who)?' active':'');
      },'mention-choice'+(selected.has(choice.who)?' active':''));
      chip.disabled=choice.disabled===true;
      if(choice.title) chip.title=choice.title;
      pick.append(chip);
    }
    field.add(pick);
  }
  const pin=field(tr('置顶'),'check',old?.pin);
  if(locked) { body.readOnly=true; pin.disabled=true; }
  if(own) {
    field.note(old.reply?tr('删除后双方都会看不到这条回复，它后面的回复也会一起隐藏，无法恢复。')
      :tr('删除后双方都会看不到这张卡片，下面的回复也会一起隐藏，无法恢复。'));
    let armed=false;
    const del=btn(tr('删除'),perform(async()=>{
      if(!armed) { armed=true; del.textContent=tr('再点一次确认'); return; }
      if(await change('delete',{id:b.id,cardId:old.id})) dialog.close();
    }),'danger');
    $('menu').prepend(del);
  }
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
async function historyPage(b,index=0) {
  const {entry,total}=await api('history',{id:b.id,index});
  if(dialog.open) dialog.close();
  const field=modal(tr('本机归档'),(index+1)+' / '+total,null,()=>true);
  for(const card of entry.cards) {
    field.note((card.mine?b.name:b.peer)+(card.agent?' · Pupu':'')+' · '+new Date(card.at).toLocaleString());
    field.add(formatted(card.body,'body'));
  }
  if(index>0) field.add(btn('←',perform(()=>historyPage(b,index-1))));
  if(index+1<total) field.add(btn('→',perform(()=>historyPage(b,index+1))));
}
function manage(b) {
  const linked=b.state==='linked';
  let name,allow,route,peerMentions;
  const field=modal(tr('看板设置'),b.title,tr('保存'),async()=>{
    if(name.value.trim()!==b.name && !await change('profile',{id:b.id,name:name.value.trim()})) return false;
    if(route?.value.trim() && !await change('route',{id:b.id,url:route.value.trim()})) return false;
    if(allow && allow.checked!==(b.agent===true) && !await change('agent',{id:b.id,enabled:allow.checked})) return false;
    if(peerMentions && peerMentions.checked!==(b.allowPeerMentions===true) && !await change('mention-policy',{id:b.id,auto:peerMentions.checked})) return false;
    return true;
  });
  if(b.capacity) {
    field.section(tr('本方用量'));
    field.note(b.capacity.cards+' / 300 · '+Math.ceil(b.capacity.bytes/1000)+' / 300 KB');
    if (b.capacity.threads) field.add(btn(tr('本机归档')+' ('+b.capacity.threads+')',perform(()=>historyPage(b))));
    if(linked) field.add(btn(tr('立即同步'),perform(async()=>{await change('sync',{id:b.id});dialog.close();})));
  }
  field.section(tr('参与成员'));
  name=field(tr('我的显示名'),'text',b.name,48);
  if(b.state!=='archived') allow=field(tr('我的 Pupu 参与'),'check',b.agent===true);
  if(linked) peerMentions=field(tr('允许对方用户直接 @ 我的 Pupu（无需确认）'),'check',b.allowPeerMentions===true);
  field.note(tr('读取双方卡片并直接发布留言；本侧 Pupu 发出的卡片无需审核。对方能否使用 Pupu 由对方决定。'));
  if(linked) field.note(tr('关闭时，对方用户 @ 你的 Pupu 需要你在共享空间里确认后才会处理；对方 Pupu @ 你的 Pupu 默认自动处理，最多连续 5 轮。'));
  field.note(`${tr('对方')}：${b.peer||tr('未加入')}${b.peer?' · '+tr('对方的 Pupu')+'：'+(b.peerAgent?tr('参与中'):tr('已暂停')):''}`);
  field.end();
  field.section(tr('同步与连接'));
  field.note(statusLine());
  if(data.internet && (linked || b.state==='joining')) {
    route=field(tr('更新对方的临时地址'),'text','',200);
    route.required=false; route.placeholder='https://…trycloudflare.com';
  }
  field.end();
  let removeArmed=false, unlinkArmed=false;
  const remove=btn(tr('删除'),perform(async()=>{
    if(!removeArmed){ removeArmed=true; remove.textContent=tr('再点一次确认'); return; }
    if(await change('remove',{id:b.id})) dialog.close();
  }),'danger');
  $('menu').prepend(remove);
  if(linked) {
    const unlink=btn(tr('解除关联'),perform(async()=>{
      if(!unlinkArmed){ unlinkArmed=true; unlink.textContent=tr('再点一次确认'); return; }
      if(await change('unlink',{id:b.id})) dialog.close();
    }),'danger');
    $('menu').prepend(unlink);
  }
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
function renderDate() {
  const now=new Date();
  const date=`${String(now.getMonth()+1).padStart(2,'0')}.${String(now.getDate()).padStart(2,'0')}`;
  const year=String(now.getFullYear());
  let weekday='';
  try { weekday=new Intl.DateTimeFormat(locale,{weekday:'long'}).format(now); } catch {}
  $('#issue-date').replaceChildren(node('span',date,'date-md'),node('span',year+(weekday?' · '+weekday:''),'date-sub'));
}
function render() {
  let b=data.boards.find(x=>x.id===current);
  if(!b) {
    b=data.boards.find(item=>item.inbox && (item.inbox.unread.length || item.inbox.decisions.length)) || data.boards[0];
  }
  current=b?.id;
  $('#status').textContent=statusLine();
  const stat=(value,label,cls='')=>{
    const box=node('div','','stat');
    box.append(node('strong',String(value),'stat-value'+(cls?' '+cls:'')),node('span',label,'stat-label'));
    return box;
  };
  $('#stats').replaceChildren(
    stat(data.boards.length,tr('看板')),
    stat(b?b.mine.cards.length+b.other.cards.length:0,tr('卡片')),
    stat(b?state(b):'—',tr('状态'),'stat-status'));
  const main=$('main');
  $('nav').replaceChildren(...data.boards.map(item=>{
    const button=btn('',()=>{current=item.id; render();},current===item.id?'active':'');
    const title=node('span',item.title);
    const attention=item.inbox ? (item.inbox.unread?.length || 0)+(item.inbox.decisions?.length || 0) : 0;
    if(attention) title.append(node('i','','nav-dot'));
    button.append(title,node('small',state(item)));
    return button;
  }));
  main.replaceChildren();
  if(!b) {
    const box=node('div','','empty');
    box.append(node('h1',tr('共享空间')),node('p',tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。')),btn(tr('新建看板'),()=>create(false),'primary'));
    main.append(box);return;
  }
  const head=node('div','','board-head');
  const titleRow=node('div','','title-row');
  titleRow.append(node('h1',b.title));
  const actions=node('div','','actions');
  if(b.state==='local') actions.append(btn(tr('邀请'),perform(()=>invite(b))));
  if(b.state!=='archived') actions.append(btn(tr('写卡片'),()=>edit(b),'primary'));
  actions.append(btn(tr('看板设置'),()=>manage(b)));
  titleRow.append(actions);
  const cast=node('div','','cast');
  cast.append(node('span',`${tr('我')}：${b.name} · ${tr('我的 Pupu 参与')}：${b.agent?tr('参与中'):tr('已暂停')}`,'cast-item'));
  cast.append(node('span',`${tr('对方')}：${b.peer||tr('未加入')}${b.peer?' · '+tr('对方的 Pupu')+'：'+(b.peerAgent?tr('参与中'):tr('已暂停')):''}`,'cast-item'));
  const issue=node('div','','issue-meta');
  issue.append(node('span',state(b),'status-chip'));
  if(b.last) issue.append(node('time',new Date(b.last).toLocaleString(),'issue-time'));
  head.append(titleRow,cast,issue);
  main.append(head);
  const inbox={unread:b.inbox?.unread || [], decisions:b.inbox?.decisions || []};
  if(inbox.decisions.length || inbox.unread.length) {
    const tips=node('section','','mention-tips');
    for(const d of inbox.decisions) {
      const row=node('div','','mention-tip decision '+d.kind);
      row.append(node('span',decisionText(d),'mention-tip-text'));
      if(d.preview) row.append(btn(`“${d.preview}”`,()=>jumpToCard(b,d.cardId,d.rootId),'mention-preview'));
      const actions=node('span','','mention-tip-actions');
      if(d.canApprove) {
        actions.append(btn(d.kind==='limit'?tr('继续一轮'):tr('允许回复'),perform(()=>change('mention-decision',{id:b.id,key:d.key,choice:'approve'})),'primary small'));
        if(d.kind==='approval') actions.append(btn(tr('以后都允许'),perform(()=>change('mention-decision',{id:b.id,key:d.key,choice:'always'})),'small'));
      }
      actions.append(btn(d.canApprove?tr('忽略'):tr('知道了'),perform(()=>change('mention-decision',{id:b.id,key:d.key,choice:'ignore'})),'quiet small'));
      row.append(actions);
      tips.append(row);
    }
    for(const item of inbox.unread) {
      const row=btn('',()=>openMention(b,item),'mention-tip unread');
      row.append(node('strong',item.fromName),node('span',` ${tr('@ 了你')}${item.preview ? ` · “${item.preview}”` : ''}`));
      tips.append(row);
    }
    main.append(tips);
  }
  if((b.candidate && b.expires>Date.now()) || b.state==='joining') {
    const box=node('section','','panel candidate');
    box.append(node('strong',(b.candidate||b.peer||'')+' · '+tr('确认码')+' '+b.code));
    box.append(node('p',tr('只接受可信同事的邀请。请当面或通过其他渠道核对确认码。')));
    if(b.candidate) box.append(btn(tr('核对一致，允许加入'),perform(()=>change('accept',{id:b.id,code:b.code})),'primary'),
      btn(tr('拒绝'),perform(()=>change('reject',{id:b.id}))));
    main.append(box);
  } else if(b.state==='local' && b.expires>Date.now()) {
    main.append(btn(tr('撤销邀请'),perform(()=>change('reject',{id:b.id})),'quiet'));
  }
  const cards=[...b.mine.cards,...b.other.cards];
  const mineIds=new Set(b.mine.cards.map(c=>c.id));
  const byId=new Map(cards.map(c=>[c.id,c]));
  const rootCard=card=>{
    let cur=card; const seen=new Set();
    while(cur?.reply && byId.has(cur.reply) && !seen.has(cur.id)) {
      seen.add(cur.id); cur=byId.get(cur.reply);
    }
    return cur || card;
  };
  const authorName=c=>{
    const name=mineIds.has(c.id)?b.name:(b.peer||tr('对方'));
    return name+(c.agent?' · Pupu':'');
  };
  const threads=new Map();
  for(const c of cards) {
    const root=c.reply && byId.has(c.reply) ? rootCard(c) : c;
    if(!threads.has(root.id)) threads.set(root.id,{root,replies:[]});
    if(root.id!==c.id) threads.get(root.id).replies.push(c);
  }
  const ordered=[...threads.values()].map(thread=>({...thread,
    replies:thread.replies.sort((x,y)=>Number(Boolean(y.pin))-Number(Boolean(x.pin))||x.at-y.at||x.id.localeCompare(y.id)),
    latest:Math.max(thread.root.at,...thread.replies.map(r=>r.at)),
  })).sort((x,y)=>Number(Boolean(y.root.pin))-Number(Boolean(x.root.pin))||y.latest-x.latest||y.root.id.localeCompare(x.root.id));
  const draftsByRoot=new Map(), looseDrafts=[];
  for(const draft of b.drafts) {
    const target=draft.reply && byId.get(draft.reply);
    const root=target && rootCard(target);
    if(root && threads.has(root.id)) {
      if(!draftsByRoot.has(root.id)) draftsByRoot.set(root.id,[]);
      draftsByRoot.get(root.id).push(draft);
    } else looseDrafts.push(draft);
  }
  const draftNode=(draft,cls,root)=>{
    const box=node('div','',cls);
    box.append(node('strong',tr('Pupu 草稿')+' · '+tr('等待确认')));
    const target=draft.reply && byId.get(draft.reply);
    if(target && target.id!==root.id) box.append(node('p',tr('回复')+' '+authorName(target),'reply-to'));
    box.append(formatted(draft.body,'body'),
      btn(tr('确认发布'),perform(()=>change('publish',{id:b.id,draft:draft.id})),'primary'),
      btn(tr('丢弃'),perform(()=>change('discard',{id:b.id,draft:draft.id}))));
    return box;
  };
  for(const draft of looseDrafts) {
    const box=draftNode(draft,'panel draft',null);
    main.append(box);
  }
  if(!ordered.length && !looseDrafts.length) {
    main.append(node('p',tr('写下团队共识、安全边界，或一个待讨论的问题。'),'empty-note'));
  }
  const grid=node('div','','cards-grid');
  const columns=[node('div','','cards-column'),node('div','','cards-column')];
  ordered.forEach((thread,index)=>{
    const c=thread.root;
    const mine=mineIds.has(c.id);
    const box=node('article','','card'+(c.pin?' pinned':'')+(highlightCard===c.id?' highlight':''));
    box.dataset.cardId=c.id;
    box.dataset.tone=String(index%4);
    box.style.order=String(index);
    const meta=node('div','','meta');
    meta.append(node('span',String(index+1).padStart(2,'0'),'card-index'));
    meta.append(node('strong',authorName(c),'byline'));
    if(c.pin) meta.append(node('span',tr('置顶'),'pin'));
    meta.append(node('time',new Date(c.at).toLocaleString()));
    if(b.state!=='archived') {
      if(mine) meta.append(btn(tr('编辑'),()=>edit(b,c)));
      if(mine && b.capacity) meta.append(btn(tr('归档'),()=>modal(tr('归档'),tr('整条讨论将从双方看板移除，副本仅保存在本机。'),tr('归档'),
        ()=>change('archive',{id:b.id,cardId:c.id,rev:b.mine.rev,peerRev:b.other.rev}))));
      meta.append(btn(tr('回复'),()=>edit(b,null,c)));
    }
    box.append(meta);
    const rootMentions=mentionLine(b,c.mentions);
    if(rootMentions) box.append(rootMentions);
    box.append(formatted(c.body,'body'));
    const threadDrafts=draftsByRoot.get(c.id)||[];
    if(thread.replies.length || threadDrafts.length) {
      const list=node('div','','thread-replies');
      if(thread.replies.length) list.append(node('div',tr('{0} 条回复',[thread.replies.length]),'thread-count'));
      const key=`${b.id}:${c.id}`;
      const pinnedReplies=thread.replies.filter(r=>r.pin), normalReplies=thread.replies.filter(r=>!r.pin);
      const collapsible=normalReplies.length>REPLY_PREVIEW;
      const hidden=collapsible && !expanded.has(key) ? normalReplies.length-REPLY_PREVIEW : 0;
      if(hidden>0) list.append(btn(tr('展开其余 {0} 条回复',[hidden]),()=>{expanded.add(key);render();},'thread-toggle'));
      const visible=hidden ? [...pinnedReplies,...normalReplies.slice(-REPLY_PREVIEW)] : thread.replies;
      for(const r of visible) {
        const item=node('div','','reply'+(r.pin?' pinned':'')+(highlightCard===r.id?' highlight':''));
        item.dataset.cardId=r.id;
        const rmeta=node('div','','reply-meta');
        const parent=r.reply && byId.get(r.reply);
        if(parent && parent.id!==c.id) rmeta.append(node('span',tr('回复')+' '+authorName(parent),'reply-to'));
        rmeta.append(node('strong',authorName(r),'byline reply-byline'));
        if(r.pin) rmeta.append(node('span',tr('置顶'),'pin'));
        rmeta.append(node('time',new Date(r.at).toLocaleString()));
        if(b.state!=='archived') {
          if(mineIds.has(r.id)) rmeta.append(btn(tr('编辑'),()=>edit(b,r)));
          rmeta.append(btn(tr('回复'),()=>edit(b,null,r)));
        }
        item.append(rmeta);
        const replyMentions=mentionLine(b,r.mentions);
        if(replyMentions) item.append(replyMentions);
        item.append(formatted(r.body,'reply-body'));
        list.append(item);
      }
      for(const draft of threadDrafts) list.append(draftNode(draft,'thread-draft',c));
      if(collapsible && expanded.has(key)) list.append(btn(tr('收起回复'),()=>{expanded.delete(key);render();},'thread-toggle'));
      box.append(list);
    }
    columns[index%2].append(box);
  });
  if(ordered.length) {
    for(const column of columns) if(column.children.length) grid.append(column);
    main.append(grid);
  }
}
document.title=tr('共享空间')+' · Pupu';
$('#title').textContent=tr('共享空间');
$('#rail-lede').textContent=tr('与另一台 Pupu 共享卡片和讨论，离线也能编辑。');
$('#rail-label').textContent=tr('看板列表');
renderDate();
for(const [id,label,fn] of [['create',tr('新建看板'),()=>create(false)],['join',tr('加入看板'),()=>create(true)],['network',tr('连接设置'),settings]]) {
  $( '#' + id ).textContent=label;
  $( '#' + id ).onclick=()=>data && fn();
}
async function refresh() {
  if(loading || dialog.open) return;
  try {
    if(paired && !csrf) {
      const auth=await fetch(endpoint);
      if(auth.status===401 || auth.status===403) throw Error('BOARD_DENIED');
      if(!auth.ok || !(csrf=(await auth.json()).csrf)) throw Error();
    }
    const next=await api('list');
    if(!loading && !dialog.open && JSON.stringify(next)!==JSON.stringify(data)) { data=next; render(); }
  } catch (e) { notify(failureMessage(e)); }
}
await refresh();
const requestedQuery=typeof location==='undefined' ? null : new URLSearchParams(location.search);
const requestedDialog=requestedQuery?.get('dialog') || '';
if (requestedQuery && (requestedQuery.has('dialog') || requestedQuery.has('theme'))) {
  try { history.replaceState(null,'',location.pathname + (requestedQuery.get('paired')==='1' ? '?paired=1' : '')); } catch {}
}
if (data && (requestedDialog==='create' || requestedDialog==='join')) {
  create(requestedDialog==='join');
}
globalThis.addEventListener?.('online',()=>{
  if(!loading && !dialog.open && data?.boards.some(b=>b.id===current && b.state==='linked')) {
    change('sync',{id:current}).catch(()=>{});
  } else refresh();
});
setInterval(refresh,3000);
