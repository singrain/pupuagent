import { tr } from '../localization.mjs';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { readJson, writeJson } from '../store.mjs';
import { clearAttachmentsInFile } from './attachments-clear.mjs';
import { interruptionType } from '../agent/run-interruption.mjs';
import { stripTurnContext, stripImageDimensionNote, CONTEXT_OPEN } from '../agent/turn-context.mjs';
import { hasUnreadMessages } from './unread.mjs';
import { sessionSummaries } from '../agent/session-summary.mjs';
import { searchSessionFile } from './session-search.mjs';
import { isEmojiOnly } from '../emoji-only.mjs';
import { cleanProjectIcon } from './project-icons.mjs';

const contentText = content => typeof content === 'string' ? content :
  (Array.isArray(content) ? content.filter(b => b.type === 'text').map(b => b.text).join('\n') : '');
/// 一条消息里带的图片块。只认真正有数据的那种，避免把工具输出里的同名结构当图。
const imageBlocks = content => Array.isArray(content)
  ? content.filter(b => b && b.type === 'image' && typeof b.data === 'string' && b.data)
  : [];
/// 读-改-写索引必须串行：writeJson 只保证「同一个文件的写入按顺序」，
/// 它管不到「读」和「写」之间的空隙。两个更新同时在跑时，后写的那个拿着自己
/// 读到的旧副本，会把对方那一笔抹掉——被删的会话删完之后又冒出来就是这样。
let indexQueue = Promise.resolve();
/// 导出是为了能直接测它的并发语义：交叠的两次读-改-写，后一次必须看到前一次的结果。
export const withIndex = (path, update) => {
  const current = indexQueue.catch(() => {}).then(async () => {
    const index = await readJson(path, { defaultId: null, deleted: [] });
    const next = await update(index);
    if (next !== null) await writeJson(path, next);
    return next;
  });
  indexQueue = current;
  return current;
};
/// A durable marker for "this file changed": size plus mtime, so an append is always visible.
export async function fileMarker(path) {
  const { mtimeMs, size } = await stat(path);
  return `${Math.round(mtimeMs)}:${size}`;
}/// Pair a read with the marker it belongs to. The marker is taken *before* the read, so if a
/// writer appends while we read, the returned marker is older than the returned content: the next
/// comparison sees a difference and reads again. That costs one extra read; taking the marker
/// afterwards would hand an old snapshot a newer marker, and the next poll would consider the
/// conversation unchanged forever.
/// Reading first and re-reading on change is not enough here: the caller writes the message list
/// and the marker into one response, so only "marker is never newer than content" is safe.
export async function boundSnapshot(path, read) {
  let marker = null;
  try { marker = await fileMarker(path); } catch { marker = null; }
  const value = await read();
  return { value, revision: marker };
}
// Finished tasks move to tasks-archive.json, but their sessions still need a name;
// live tasks win when an id appears in both files.
export async function taskSessionTitles(root) {
  const live = (await readJson(join(root, 'tasks.json'), { tasks: [] }))?.tasks || [];
  const archived = (await readJson(join(root, 'tasks-archive.json'), { tasks: [] }))?.tasks || [];
  const titles = new Map();
  for (const file of await readdir(root)) {
    if (!/^task-session-[\w-]+\.json$/.test(file)) continue;
    const pointer = await readJson(join(root, file), null);
    if (!pointer?.path) continue;
    const task = [...live, ...archived].find(item => `task-session-${item.id}.json` === file);
    titles.set(resolve(pointer.path), task?.title || tr('定时任务'));
  }
  return titles;
}

export class SessionHistory {
  constructor(root) { this.root = root; this.directory = join(root, 'sessions'); this.activePath = join(root, 'active-session.json'); this.indexPath = join(root, 'session-history.json'); this.paths = new Map(); }
  /// A durable marker for "this session's messages changed". A phone polls every ~1.2s, so a turn
  /// that starts and finishes between two polls leaves no trace in a transient busy flag: both
  /// polls read busy=false. File size and mtime change on every append and survive restarts, so a
  /// finished turn stays observable afterwards. id -> path is stable, so it is cached.
  async revision(id) {
    if (!/^[\w-]+$/.test(id)) return null;
    let path = this.paths.get(id);
    if (!path) {
      const item = (await sessionSummaries(this.directory)).find(entry => entry.id === id);
      if (!item) return null;
      path = item.path; this.paths.set(id, path);
    }
    try { return await fileMarker(path); }
    catch { this.paths.delete(id); return null; }
  }
  async inventory() {
    await mkdir(this.directory, { recursive: true });
    const taskPaths = await taskSessionTitles(this.root);
    const active = await readJson(this.activePath, null);
    // 只读每条会话的首尾两小段，不再把整个文件读一遍。
    // 以前这里是 SessionManager.list，它为一的标题和条数要把每个会话从头读到尾，
    // 还顺带拼一份没人用的全文搜索串——主会话上百兆，每次刷列表都要重读一遍。
    const items = await sessionSummaries(this.directory);
    const index = await readJson(this.indexPath, { defaultId: null, deleted: [] });
    if (!index.defaultId) {
      const first = items.filter(s => !taskPaths.has(resolve(s.path))).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))[0];
      if (first) {
        // 同样在锁内写：这里只补一个空的 defaultId，不能拿旧副本盖掉删除记录。
        await withIndex(this.indexPath, current => (current.defaultId ? null : { ...current, defaultId: first.id }));
        index.defaultId = first.id;
      }
    }
    const visible = items.filter(s => !index.deleted.includes(s.id) || s.id === index.defaultId);
    // 置顶的排在最前，顺序就是钉上去的先后；其余里面主会话仍在前。
    // 同组内不动原顺序：sort 是稳定的，sessionSummaries 给的时间序照旧。
    const pinned = Array.isArray(index.pinned) ? index.pinned : [];
    const pinnedRank = new Map(pinned.map((id, at) => [id, at]));
    visible.sort((a, b) => {
      const left = pinnedRank.get(a.id);
      const right = pinnedRank.get(b.id);
      if (left != null && right != null) return left - right;
      if (left != null) return -1;
      if (right != null) return 1;
      return Number(b.id === index.defaultId) - Number(a.id === index.defaultId);
    });
    // 未读要能报出一个真实条数，所以每个会话都要知道「读到哪里」和「对方写到多少」。
    // readAt 是用户真的看见过的时间点；没有记录就当作从没见过，按全部未读算。
    const readAt = index.readAt || {};
    // 先并发算好未读条数再拼行：map 回调是同步的，里面不能 await。
    // 先并发算好哪些会话有未读再拼行：map 回调是同步的，里面不能 await。
    // 一件事只算 1：一个任务中间可能来回几十轮，按条数会变成几十，而且对不上人心里那个数。
    const flags = new Map(await Promise.all(
      visible.map(async s => [s.id, await hasUnreadMessages(s.path, readAt[s.id])])));
    // 项目 = 一条普通会话多一层身份（绑定目录 + 一句职责）。它仍然是能聊、能看的会话，
    // 唯一的区别是主会话可以往它里面派活。任务会话只读，优先级最高。
    const projects = index.projects || {};
    return { defaultId: index.defaultId, activeId: visible.find(s => s.path === active?.path)?.id || null,
      items: visible.map(s => ({ id: s.id, path: s.path, isDefault: s.id === index.defaultId,
        title: index.titles?.[s.id] || taskPaths.get(resolve(s.path)) || s.name || (s.firstMessage === '(no messages)' ? '' : s.firstMessage).replace(/\s+/g, ' ').slice(0, 45) || tr('新对话'),
        kind: taskPaths.has(resolve(s.path)) ? 'task' : (projects[s.id] ? 'project' : 'chat'),
        project: projects[s.id] || null,
        pinned: pinnedRank.has(s.id),
        // Where the conversation came from. Absent means it was started in this window.
        source: index.sources?.[s.id] || null,
        updatedAt: s.modified.toISOString(), messageCount: s.messageCount,
        // 未读 = 你看过之后，又有人写进来。会话级，一条也算 1，不管里面几轮。
        // 未读 = 你看过之后，又有人写进来。会话级，一条也算 1，不管里面几轮。
        //
        // 任务会话不算：它是只读的（侧栏本就不展示），里面是我干活的中间过程，
        // 不是有人回你话。算了就会变成——角标亮着、通知弹出来，点进去却是
        // 一个本来就不该看到的只读页。任务的结果走通知那条路。
        unread: taskPaths.has(resolve(s.path)) ? 0 : (flags.get(s.id) ? 1 : 0) })) };
  }
  /// 把某个会话标成「看到了」：记下当前时刻，之后的回复才算新的。
  async markRead(id, at = new Date().toISOString()) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    // 这一步在删除之后经常紧跟着发生。它必须在锁内读-改-写：拿着锁外的旧副本
    // 写回去，会把刚写进去的 deleted 一起抹掉，被删的那一行过几秒又出现。
    await withIndex(this.indexPath, index => ({
      ...index,
      readAt: { ...(index.readAt || {}), [id]: index.readAt?.[id] > at ? index.readAt[id] : at },
    }));
    return at;
  }
  /// 所有会话的未读总和。Dock 上那个数字只认这个来源。
  async unreadTotal() {
    const { items } = await this.inventory();
    return items.reduce((sum, item) => sum + (item.unread || 0), 0);
  }
  async list() {
    const result = await this.inventory();
    return { ...result, items: result.items.map(({ path, ...item }) => item) };
  }
  /// 在「聊过的内容」里找一句话：会话标题和正文一起搜。
  ///
  /// 标题已经在内存里，立刻给；正文在磁盘上，按最近改动的时间从新到旧一段段流式扫。
  /// 扫描有预算，超出就带着已经找到的结果回来并标 partial：宁可少几条，
  /// 不能让人盯着一个转圈等十秒。
  async search(query, { limit = 60, perSession = 3, budgetMs = 2500, includeTitles = true, excludeTasks = false } = {}) {
    const needle = String(query ?? '').trim();
    if (!needle) return { query: '', hits: [], partial: false, truncated: false };
    const { items: all } = await this.inventory();
    const items = excludeTasks ? all.filter(item => item.kind !== 'task') : all;
    const lower = needle.toLowerCase();
    // 标题是从首条消息截出来的，可能挟着每轮上下文块。标题只有前几十字，
    // 块尾的闭合标记早就被截掉了，stripTurnContext 清不干净：再按开标记切一刀。
    // 搜到的和显示的都得是这句干净的，否则搜「secret」会命中用户从没见过的内部文本。
    const cleanTitle = value => stripTurnContext(value ?? '').split(CONTEXT_OPEN)[0].trim();
    const hits = [];
    let truncated = false;
    // 标题命中先出：人给会话起的名字，比任何正文片段都更像他要找的那件事。
    // 界面自己手里就有刚改过名的那份列表，可以只要正文：标题先出、正文慢慢补，
    // 不用让人对着空白等两秒。
    if (includeTitles) {
      for (const item of items) {
        const title = cleanTitle(item.title);
        if (!title || !title.toLowerCase().includes(lower)) continue;
        hits.push({ sessionId: item.id, kind: item.kind, title,
          messageId: null, role: null, snippet: null, at: item.updatedAt });
        if (hits.length >= limit) {
          truncated = true;
          break;
        }
      }
    }
    // 正文按最近改动的时间倒序扫：找「上次说的那句」时，先命中的通常就是它。
    const newest = items.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const deadline = budgetMs > 0 ? Date.now() + budgetMs : Infinity;
    let partial = false;
    for (const item of newest) {
      if (hits.length >= limit) {
        truncated = true;
        break;
      }
      const found = await searchSessionFile(item.path, needle, {
        limit: Math.min(perSession, limit - hits.length), deadline });
      for (const hit of found.hits) {
        hits.push({ sessionId: item.id, kind: item.kind, title: cleanTitle(item.title), ...hit });
      }
      if (found.partial || Date.now() > deadline) {
        partial = true;
        break;
      }
    }
    return { query: needle, hits, partial, truncated };
  }
  async target(id) {
    const { items } = await this.inventory();
    const item = items.find(item => item.id === id && item.kind !== 'task');
    if (!item || !/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    return { id: item.id, path: item.path };
  }
  async open(id, activate = false, window = null) {
    const { items } = await this.inventory();
    const item = items.find(s => s.id === id);
    if (!item || !/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    if (activate && item.kind === 'task') throw new Error('TASK_SESSION_READ_ONLY');
    if (activate) await writeJson(this.activePath, { path: item.path });
    // 看到的截止时间必须在读内容之前定下来：读的瞬间可能有新回复正在追加，
    // 拿读完之后的时间去记，就会把那条没来得及显示的回复当成已看过。
    // 非激活的读（侧栏预览、后台清理）不算用户看过，不改已读位置。
    if (activate) await this.markRead(id);
    // Never show
    // thinking, tool arguments/results, system prompts or credentials in history.
    // The marker must precede *opening* the session, not merely reading its branch: PI's
    // SessionManager loads the whole file into memory in its constructor, so opening first would
    // hand an already-loaded snapshot a newer marker and hide a reply that arrived in between.
    const { value, revision } = await boundSnapshot(item.path, async () => {
      const manager = SessionManager.open(item.path, this.directory, this.root);
      // A reaction is not a message of its own: it belongs to the user message it followed, which
      // is what the person sees — a face under their own line, not a Pupu bubble holding an emoji.
      // The branch is walked in order and the reaction is folded into the last user message
      // already emitted. appendCustomEntry parents itself to the current leaf, so the entry always
      // comes after that message: "last user message so far" is exactly the right target.
      const projected = [];
      // 最后一条清单。它是会话状态，不是消息：投影完挂到返回对象上，不进 messages。
      let latestPlan = null;
      // 这一轮是「计划」还是「三思」，记在紧挨着的那条用户消息上：标签不属于回答，
      // 也不属于模型看到的内容，它只回答「我那句是用什么方式问的」。
      // 标记是在 prompt 之前写的，所以它后面紧跟着的就是这条用户消息。
      let pendingMode = null;
      // 思考链写在回答之前（先想后说），投影时先存着，等后面那条回答出现再挂上去。
      // 跟 pendingMode 同一个套路：标记本身不成一条消息，它只说“下一条该怎么看”。
      let pendingReasoning = null;
      const project = e => {
      if (e.type === 'custom' && e.customType === 'pupu-reasoning' && typeof e.data?.text === 'string') {
        // 拼接而不是覆盖：模型常常是「想 → 调工具 → 再想 → 回答」，
        // 直接赋值会把前面那段抹掉，回看时只剩最后一段。
        const piece = e.data.text;
        pendingReasoning = pendingReasoning ? `${pendingReasoning}\n\n${piece}` : piece;
        return [];
      }
      if (e.type === 'custom' && e.customType === 'pupu-turn-mode' && typeof e.data?.mode === 'string') {
        pendingMode = e.data.mode;
        return [];
      }
      if (e.type === 'custom' && e.customType === 'pupu-react' && typeof e.data?.emoji === 'string') {
        let target = -1;
        for (let i = projected.length - 1; i >= 0; i -= 1) {
          if (projected[i].role !== 'user') continue;
          target = i;
          break;
        }
        if (target < 0) return [];
        // 同一轮里模型既调了 react、又把表情写成了正文：那条纯表情的助手消息和挂在
        // 用户消息下的表情是同一个回应。屏幕上应該只出现一次，所以丢掉气泡。
        for (let i = projected.length - 1; i > target; i -= 1) {
          if (!isEmojiOnly(projected[i].text)) break;
          projected.splice(i, 1);
        }
        projected[target] = { ...projected[target], react: { emoji: e.data.emoji } };
        return [];
      }
      if (e.type === 'custom' && e.customType === 'pupu-image' && typeof e.data?.data === 'string') {
        // 助手发出来的图。跟用户发的图一样，消息里只带「有一张、类型、字节数」，
        // 图本身按消息 id 单独取；否则每次刷新都要把这张 base64 再传一遍。
        return [{ id: e.id, role: 'assistant', text: typeof e.data.caption === 'string' ? e.data.caption : '',
          images: [{ index: 0, mimeType: typeof e.data.mimeType === 'string' ? e.data.mimeType : '', bytes: e.data.data.length }],
          createdAt: e.timestamp }];
      }
      if (e.type === 'custom' && e.customType === 'pupu-dream' && typeof e.data?.text === 'string') {
        // 旧版梦只做展示兼容，不改写历史文件。
        return [{ id: e.id, role: 'assistant', text: e.data.text, images: [], createdAt: e.timestamp,
          dream: true }];
      }
      if (e.type === 'custom' && e.customType === interruptionType && typeof e.data?.text === 'string') {
        return [{ id: e.id, role: 'assistant', text: e.data.text, images: [], createdAt: e.timestamp }];
      }
      // 选择题卡片走同一套投影：问题文本还是 text，选项放在 choice 里，
      // 前端看到 choice 就渲染成卡片。卡片不是从回答文字里用正则抠出来的——
      // 抠「A.」「B.」看起来省事，改一句措辞或换个编号就失效了。
      if (e.type === 'custom' && e.customType === 'pupu-choice' && typeof e.data?.question === 'string') {
        const options = Array.isArray(e.data.options) ? e.data.options : [];
        return [{ id: e.id, role: 'assistant', text: e.data.question, images: [], createdAt: e.timestamp,
          choice: { options: options.map(option => ({ id: String(option.id), label: String(option.label),
            ...(option.hint ? { hint: String(option.hint) } : {}) })),
            allowFreeText: e.data.allowFreeText !== false, multiSelect: e.data.multiSelect === true } }];
      }
      if (e.type !== 'message' || !['user', 'assistant'].includes(e.message.role)) return [];
      // The per-turn context block rides along in the user message so the request prefix stays
      // cacheable; it is internal, so it must not appear as something the user typed.
      // 三思的草稿曾经被拼进过用户消息（已在 prompt 那一侧修掉）。已经落盘的那些不该
      // 变成「用户打的字」，这里按那个固定开头截断，气泡里只留原话。
      const raw = stripImageDimensionNote(stripTurnContext(contentText(e.message.content)));
      const text = raw.replace(/\n*前两轮草稿（用户看不到[\s\S]*$/, '').trim() || raw.trim();
      // 用户发过的图以前只留文字，图直接不见了：历史里看到的和当时发的是两回事。
      // 这里只带元信息（什么类型、多大），不带 base64——一条图近 1MB，整段塞进消息列表
      // 会让每次刷新都传几百兆。真要看图时按 id 单独取，见 attachment_image。
      const images = imageBlocks(e.message.content).map((block, index) => ({
        index,
        mimeType: typeof block.mimeType === 'string' ? block.mimeType : '',
        bytes: typeof block.data === 'string' ? block.data.length : 0,
      }));
      const turnMode = e.message.role === 'user' ? pendingMode : null;
      if (e.message.role === 'user') pendingMode = null;
      // 思考属于后面那条回答，不属于上面的对话：只有 assistant 消息才领走它。
      const reasoning = e.message.role === 'assistant' ? pendingReasoning : null;
      if (e.message.role === 'assistant') pendingReasoning = null;
      return [{ id: e.id, role: e.message.role, text, images, createdAt: e.timestamp, ...(turnMode ? { mode: turnMode } : {}), ...(reasoning ? { reasoning } : {}) }];
      };
      manager.getBranch().forEach(e => {
        // 清单不进消息流：它是给界面看的状态，不是对话内容。
        // 这里只记下最后一条，投影完挂到返回对象上。
        if (e.type === 'custom' && e.customType === 'pupu-plan' && Array.isArray(e.data?.items)) {
          latestPlan = { items: e.data.items, updatedAt: e.data.updatedAt || '' };
        }
        projected.push(...project(e));
      });
      // 纯图片消息没有文字，以前被这里整条丢掉，所以历史里连“我发过一张图”都看不到。
      // 卡片同理：问题文本为空时不能把整张卡片一起丢掉。表情不单独成条，只跟着用户消息走。
      const visible = projected.filter(m => m.text.trim() || m.images.length || m.choice || m.react);
      // 反过来的一种：工具调用先落了盘，那条纯表情的回复才跟着写进来。折叠那一步它还不
      // 存在，于是会作为一条气泡冒出来，和挂在你说那句话下面的同一个表情重复。
      // 这一遍必须排在过滤之后：中间那些不显示的条目（只有思考、没有正文的助手消息）
      // 会挡在中间，看着「下一条」不是那个表情，就白放过去了。
      for (let i = 0; i < visible.length; i += 1) {
        const message = visible[i];
        if (message.role !== 'user' || !message.react) continue;
        const emoji = String(message.react.emoji || '').trim();
        while (i + 1 < visible.length
          && visible[i + 1].role === 'assistant'
          && isEmojiOnly(visible[i + 1].text)
          && String(visible[i + 1].text).trim() === emoji) {
          visible.splice(i + 1, 1);
        }
      }
      return { messages: visible, plan: latestPlan };
    });
    // 一次只搬一窗。二十年式长的会话整份投影后有 78MB，越进程边界要序列化、要在 UI 线程
    // 反序列化，打开一个会话就卡住几百毫秒。窗口从最新一端算起：offset 0 是最近的那段，
    // 往上翻再要 offset 更大的一段。不传窗口就还是老行为。
    const messages = value.messages;
    const plan = value.plan;
    const total = messages.length;
    if (!window) return { id: item.id, title: item.title, kind: item.kind, messages, total, revision, plan };
    // 两种指定方式：从最新一端数的 offset（Mac 窗口往上翻），或者一个绝对位置 before
    // （手机那条链路一直这么算）。两者最终都落到同一段 [start, end)。
    const limit = Math.max(0, window.limit || total);
    const anchor = window.anchor ? messages.findIndex(m => m.id === window.anchor) : -1;
    const end = anchor >= 0 ? Math.min(total, anchor + Math.ceil(limit / 2)) : window.before == null
      ? Math.max(0, total - Math.max(0, window.offset || 0))
      : Math.min(Math.max(0, window.before), total);
    const start = Math.max(0, end - limit);
    return { id: item.id, title: item.title, kind: item.kind, ...(window.anchor ? { windowEnd: end } : {}), messages: messages.slice(start, end), total, revision, plan };
  }
  /// 单块的图片数据按需取，不进消息列表。
  ///
  /// 这里限死成「只读已存在的会话文件」，不接受路径：参数是会话 id + 消息 id，
  /// 两者都要先在清单里验过，否则一个拼出来的 id 就能把整块硬盘当图读出来。
  async messageImage(sessionId, messageId, index = 0) {
    const { items } = await this.inventory();
    const item = items.find(s => s.id === sessionId);
    if (!item || !/^[\w-]+$/.test(sessionId)) throw new Error('SESSION_NOT_FOUND');
    const { value } = await boundSnapshot(item.path, async () => {
      const manager = SessionManager.open(item.path, this.directory, this.root);
      // 图有两个来源：别人发进来的消息，和我发出去的 pupu-image 记录。
      // 两者必须走同一道门：参数只能是会话 id + 消息 id，拼不出路径。
      const entry = manager.getBranch().find(e => e.id === messageId
        && (e.type === 'message' || (e.type === 'custom' && e.customType === 'pupu-image')));
      if (!entry) return [];
      if (entry.type === 'custom') return entry.data?.data ? [{ type: 'image', mimeType: entry.data.mimeType, data: entry.data.data }] : [];
      return imageBlocks(entry.message?.content);
    });
    const block = value[index];
    if (!block) throw new Error('IMAGE_NOT_FOUND');
    return {
      mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/png',
      data: block.data,
    };
  }
  // A user-chosen name wins over every derived title (task name / session name / first
  // message). It lives in the same index that already holds the default and hidden ids,
  // so it survives restarts; deleting a session only hides it, so the name comes back
  /// 把一条已有对话升格为项目，或更新它的绑定目录／职责。历史原封不动：
  /// 项目身份只是索引里的一条记录，不迁移、不复制会话文件。
  async setProject(id, { root = '', brief = '', icon = null } = {}) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    const { items } = await this.inventory();
    const item = items.find(entry => entry.id === id);
    if (!item) throw new Error('SESSION_NOT_FOUND');
    // 主会话只派活，不接活：它若同时是项目，派活就有了一条绕回自己的路。
    if (item.isDefault) throw new Error('DEFAULT_SESSION_NOT_PROJECT');
    if (item.kind === 'task') throw new Error('TASK_SESSION_READ_ONLY');
    const cleanRoot = String(root ?? '').trim();
    // 相对路径会被解释到进程的 cwd 上，那取决于谁在跑，不是用户选的那个目录。
    if (cleanRoot && !cleanRoot.startsWith('/')) throw new Error('PROJECT_ROOT_INVALID');
    const entry = { root: cleanRoot ? resolve(cleanRoot) : '', brief: String(brief ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) };
    await withIndex(this.indexPath, index => {
      const projects = { ...(index.projects || {}) };
      // icon 缺省（老客户端 / 只改目录）就不动它：设置目录不该顺手把图标抹了。
      // 认得白的才写，认不得的当没选过，免得索引里存着一个这版画不出来的 id。
      const nextIcon = icon === null
        ? String(projects[id]?.icon || '')
        : cleanProjectIcon(icon);
      if (nextIcon) entry.icon = nextIcon;
      projects[id] = entry;
      return { ...index, projects };
    });
    return { id, project: entry };
  }
  /// 置顶只是换个位置：不碰内容、更新时间、未读，也不改它的项目身份。
  /// 取消就把它从名单里拿掉，其余通过者顺序不变。
  async setPinned(id, pinned) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    const { items } = await this.inventory();
    if (!items.some(item => item.id === id)) throw new Error('SESSION_NOT_FOUND');
    await withIndex(this.indexPath, index => {
      const list = (Array.isArray(index.pinned) ? index.pinned : []).filter(each => each !== id);
      // 新钉的排前面：最近动的那条离手最近。
      return { ...index, pinned: pinned ? [id, ...list] : list };
    });
    return { id, pinned: Boolean(pinned) };
  }
  /// 取消项目身份，会话本身和它的历史都留着，只是变回普通对话。
  async clearProject(id) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    await withIndex(this.indexPath, index => {
      const projects = { ...(index.projects || {}) };
      delete projects[id];
      return { ...index, projects };
    });
    return { id, project: null };
  }
  // with the session. Task sessions stay read-only: their title belongs to the task.
  /// 往会话里写一份任务清单。
  ///
  /// 清单属于会话，不属于进程：切走、重启、看别的会话都不该把它弄丢。
  /// 存成 custom entry 而不是消息，是为了让它进不了模型上下文——它是给界面
  /// 看的状态，不是对话内容，每轮让模型重读一遍纯属烧 token。
  ///
  /// 引擎每轮结束时调一次，且只在清单真的变了时调；这里不做去重判断，
  /// 因为判断要知道“上一次存的是什么”，那属于调用方的上下文。
  async appendPlan(sessionId, items) {
    // 空清单不写：它只说明「这一轮没列清单」，存一条空记录反而会让下次读
    // 把上一份真的清单盖掉。不写就是不动，读取还是原来那份。
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return;
    const { items: sessions } = await this.inventory();
    const item = sessions.find(s => s.id === sessionId);
    if (!item || !/^[\w-]+$/.test(sessionId)) throw new Error('SESSION_NOT_FOUND');
    const manager = SessionManager.open(item.path, this.directory, this.root);
    manager.appendCustomEntry('pupu-plan', {
      items: list.map(entry => ({
        step: String(entry?.step ?? ''),
        status: String(entry?.status ?? 'pending'),
        ...(entry?.note ? { note: String(entry.note) } : {}),
      })),
      updatedAt: new Date().toISOString(),
    });
  }

  /// 往会话里写一段模型的思考链。
  ///
  /// 引擎自己写（它手上有 manager），这里给测试和以后的离线工具用——
  /// 两处必须走同一种 entry，否则投影只认得出其中一处写的。
  async appendReasoning(sessionId, text) {
    const { items } = await this.inventory();
    const item = items.find(s => s.id === sessionId);
    if (!item || !/^[\w-]+$/.test(sessionId)) throw new Error('SESSION_NOT_FOUND');
    const manager = SessionManager.open(item.path, this.directory, this.root);
    manager.appendCustomEntry('pupu-reasoning', { text: String(text ?? '') });
  }

  // The session file is authoritative if the app exits before dreams.json is saved.
  async appendDream(sessionId, text, day, model, eligible = () => true) {
    const { items } = await this.inventory();
    const item = items.find(s => s.id === sessionId);
    if (!item || !/^[\w-]+$/.test(sessionId)) throw new Error('SESSION_NOT_FOUND');
    if (!eligible() || !item.isDefault || item.source || item.kind === 'task') return null;
    const manager = SessionManager.open(item.path, this.directory, this.root);
    const branch = manager.getBranch();
    if (day && branch.some(e => e.message?.pupuDreamDay === day)) return false;
    const previous = branch.findLast(e => e.message?.role === 'assistant')?.message;
    manager.appendMessage({
      role: 'assistant', content: [{ type: 'text', text: String(text) }],
      timestamp: Date.now(), stopReason: 'stop', pupuDreamDay: day,
      api: model?.api ?? previous?.api ?? 'openai-completions',
      provider: model?.provider ?? previous?.provider ?? 'pupu-custom',
      model: model?.model ?? previous?.model ?? 'pupu',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    });
    return true;
  }

  async rename(id, title) {
    const clean = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('SESSION_TITLE_REQUIRED');
    const { items } = await this.inventory();
    const item = items.find(entry => entry.id === id);
    if (!item || !/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    if (item.kind === 'task') throw new Error('SESSION_RENAME_READ_ONLY');
    await withIndex(this.indexPath, index => ({
      ...index,
      titles: { ...(index.titles || {}), [id]: clean },
    }));
    return { id, title: clean };
  }
  async remove(id, { protectActive = false } = {}) {
    const { items, activeId, defaultId } = await this.inventory();
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    // 已经隐起来的再删一次，结果和第一次一样，那就当成功。
    // 用户在忙碌时点了一下（那时前端拦住不给删）、忙完再点一下，很容易落到这里；
    // 报一句「没能删除，请重试」只是在说一件已经成了的事。
    const item = items.find(s => s.id === id);
    if (id === defaultId) throw new Error('DEFAULT_SESSION_PROTECTED');
    // Retain the PI log for undo and for scheduler references. Only remove it
    // from user-visible history; never touch memories, configuration or tasks.
    if (activeId === id) {
      if (protectActive) throw Error('SESSION_ACTIVE');
      const fallback = items.find(s => s.id === defaultId && s.kind === 'chat');
      if (!fallback) throw new Error('DEFAULT_SESSION_NOT_FOUND');
      await writeJson(this.activePath, { path: fallback.path });
    }
    // 已知就幂等：两次点同一个会话，不该报错。
    let alreadyHidden = false;
    await withIndex(this.indexPath, index => {
      if (index.deleted.includes(id) && id !== index.defaultId) {
        alreadyHidden = true;
        return null;
      }
      // 在锁内重读、在锁内改：拿着锁外读到的旧副本写回去，会把别人刚写进去的
      // 删除记录抹掉——那一行过几秒又冒出来。
      return {
        ...index,
        deleted: [...new Set([...index.deleted, id])],
        // 删掉的会话不该还占着一个置顶位置：下次建会话时它不在了，名单却还长。
        pinned: (Array.isArray(index.pinned) ? index.pinned : []).filter(each => each !== id),
      };
    });
    if (alreadyHidden) return this.list();
    if (!item) throw new Error('SESSION_NOT_FOUND');
    return this.list();
  }
  async restore(id) {
    await withIndex(this.indexPath, index => {
      if (!index.deleted.includes(id)) throw new Error('SESSION_NOT_FOUND');
      return { ...index, deleted: index.deleted.filter(value => value !== id) };
    });
    return this.list();
  }
  /// Explicit clearing of one session's attachment bytes. Deliberately separate from
  /// remove(): remove only hides a session and keeps the PI log for undo, so the bytes stay
  /// on disk — this one actually reclaims them, and it works for the default session and for
  /// sessions that are currently just hidden. `busy` is supplied by the caller, which is the
  /// only layer that knows whether a turn is running against this file.
  async clearAttachments(id, { busy = false } = {}) {
    // Validated before anything is used as a lookup key.
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    if (busy) throw new Error('SESSION_BUSY');
    // Resolved through SessionManager.list rather than inventory(): inventory filters out hidden
    // sessions, so a hidden one answered SESSION_NOT_FOUND and could not be cleared at all — the
    // opposite of what "delete only hides it" promises. Nothing here restores it, switches the
    // active session or touches the undo index: it only rewrites that one file.
    const all = await sessionSummaries(this.directory);
    const item = all.find(entry => entry.id === id);
    if (!item) throw new Error('SESSION_NOT_FOUND');
    const taskPaths = await taskSessionTitles(this.root);
    if (taskPaths.has(resolve(item.path))) throw new Error('TASK_SESSION_READ_ONLY');
    return clearAttachmentsInFile({ file: item.path });
  }
  async create() {
    await mkdir(this.directory, { recursive: true });
    const manager = SessionManager.create(this.root, this.directory);
    // PI defers empty-session persistence until the first message; store just its
    // own header so a newly created conversation can also survive app restart.
    await writeFile(manager.getSessionFile(), `${JSON.stringify(manager.getHeader())}\n`, { flag: 'wx', mode: 0o600 });
    await writeJson(this.activePath, { path: manager.getSessionFile() });
    return this.open(manager.getSessionId());
  }
  /// A conversation started by a channel (企业微信/飞书) must never take over the window:
  /// it is created with a title and a source, and it deliberately does not touch the active
  /// pointer, so the person in front of the Mac keeps whichever conversation they had open.
  async createDetached({ title, source } = {}) {
    await mkdir(this.directory, { recursive: true });
    const manager = SessionManager.create(this.root, this.directory);
    await writeFile(manager.getSessionFile(), `${JSON.stringify(manager.getHeader())}\n`, { flag: 'wx', mode: 0o600 });
    const id = manager.getSessionId();
    await withIndex(this.indexPath, index => ({
      ...index,
      ...(title ? { titles: { ...(index.titles || {}), [id]: String(title).slice(0, 60) } } : {}),
      ...(source ? { sources: { ...(index.sources || {}), [id]: source } } : {}),
    }));
    return { id, path: manager.getSessionFile() };
  }
}
