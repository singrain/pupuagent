import { absoluteHostPath } from './host-path.mjs';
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
/// Image blocks inside one message. Only blocks with real data count, so look-alike structures in tool output are not taken for images.
const imageBlocks = content => Array.isArray(content)
  ? content.filter(b => b && b.type === 'image' && typeof b.data === 'string' && b.data)
  : [];
/// Index read-modify-write must be serial: writeJson only orders writes to one
/// file, not the gap between a read and a write. With two concurrent updates the
/// later one overwrites the earlier — which is how a deleted session came back.
let indexQueue = Promise.resolve();
/// Exported so concurrency can be tested directly: of two overlapping read-modify-writes, the second must see the first.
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

/// Shared-space @ replies use dedicated board-session pointer files. They are
/// internal working context and must never appear as user chats in inventory,
/// search, unread counts or navigation.
export async function boardSessionPaths(root) {
  const paths = new Set();
  let files;
  try { files = await readdir(root); } catch { return paths; }
  for (const file of files) {
    if (!/^board-session-.*\.json$/.test(file)) continue;
    const pointer = await readJson(join(root, file), null);
    if (typeof pointer?.path === 'string' && pointer.path) paths.add(resolve(pointer.path));
  }
  return paths;
}

/// Append a scheduled outcome to an already-open SessionManager.
///
/// Exported so the engine can use its live manager when that exact session is mid-turn;
/// opening a second manager on the same file would create a sibling branch and make the
/// outcome disappear from the model's next context.
export function appendScheduledToManager(manager, sessionId, { eventId, taskId, kind, title, text, createdAt } = {}) {
  const body = String(text ?? '').trim();
  if (!body) return null;
  const branch = manager.getBranch();
  if (eventId) {
    const existing = branch.find(e => e.type === 'message' && e.message?.pupuScheduled?.eventId === eventId);
    if (existing) return { sessionId, messageId: existing.id };
  }
  const previous = branch.findLast(e => e.message?.role === 'assistant')?.message;
  const stamp = Date.parse(createdAt || '');
  const messageId = manager.appendMessage({
    role: 'assistant', content: [{ type: 'text', text: body }],
    timestamp: Number.isFinite(stamp) ? stamp : Date.now(), stopReason: 'stop',
    pupuScheduled: { eventId: String(eventId || ''), taskId: String(taskId || ''),
      kind: String(kind || ''), title: String(title || ''), createdAt: String(createdAt || '') },
    api: previous?.api ?? 'openai-completions',
    provider: previous?.provider ?? 'pupu-custom',
    model: previous?.model ?? 'pupu',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
  return { sessionId, messageId };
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
    const internalPaths = await boardSessionPaths(this.root);
    const active = await readJson(this.activePath, null);
    // Reads only the head and tail of each session file instead of the whole file:
    // SessionManager.list needed title and count, read every session end to end and
    // built an unused search blob — with a 100MB main session, on every list refresh.
    // Board @ workers keep their PI transcript for context, but it is not a user chat.
    const items = (await sessionSummaries(this.directory))
      .filter(s => !internalPaths.has(resolve(s.path)));
    const index = await readJson(this.indexPath, { defaultId: null, deleted: [] });
    if (!index.defaultId) {
      const first = items.filter(s => !taskPaths.has(resolve(s.path))).sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))[0];
      if (first) {
        // Write inside the lock too: this only fills an empty defaultId, and must not clobber deletions.
        await withIndex(this.indexPath, current => (current.defaultId ? null : { ...current, defaultId: first.id }));
        index.defaultId = first.id;
      }
    }
    const visible = items.filter(s => !index.deleted.includes(s.id) || s.id === index.defaultId);
    // Pinned first, in pin order; then the main session; otherwise keep the order
    // (sort is stable, so sessionSummaries' time order stays).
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
    // Unread needs a real count, so each session needs “read up to where” and “written up to where”.
    // readAt is when the user really saw it; without a record, everything counts unread.
    const readAt = index.readAt || {};
    // Count unread in parallel before building rows: the map callback is synchronous.
    // One thing counts as 1: a task can span dozens of turns, which matches no one's idea of "how many".
    const flags = new Map(await Promise.all(
      visible.map(async s => [s.id, await hasUnreadMessages(s.path, readAt[s.id])])));
    // Project = an ordinary session plus an identity (a folder + a role). Still talkable
    // and readable; the difference is the main session can delegate into it. Task sessions are read-only and first.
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
        // Unread = somebody wrote after you looked. Per session: 1 regardless of turns.
        //
        // Task sessions do not count: read-only, hidden from the sidebar — its turns are
        // my working steps, not replies to you. Task results take the notice path.
        unread: taskPaths.has(resolve(s.path)) ? 0 : (flags.get(s.id) ? 1 : 0) })) };
  }
  /// Mark a session as seen: record now; only later replies are new.
  async markRead(id, at = new Date().toISOString()) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    // Often runs right after delete, so the read-modify-write must hold the lock:
    // writing an unlocked copy back wipes the fresh `deleted`, and the row reappears.
    await withIndex(this.indexPath, index => ({
      ...index,
      readAt: { ...(index.readAt || {}), [id]: index.readAt?.[id] > at ? index.readAt[id] : at },
    }));
    return at;
  }
  /// Sum of unread across sessions — the only source for the dock badge.
  async unreadTotal() {
    const { items } = await this.inventory();
    return items.reduce((sum, item) => sum + (item.unread || 0), 0);
  }
  async list() {
    const result = await this.inventory();
    return { ...result, items: result.items.map(({ path, ...item }) => item) };
  }
  /// Search what was said: session titles and bodies together.
  ///
  /// Titles are in memory so they come at once; bodies stream from newest to oldest.
  /// The scan has a budget: overrun returns what it found, marked partial.
  async search(query, { limit = 60, perSession = 3, budgetMs = 2500, includeTitles = true, excludeTasks = false } = {}) {
    const needle = String(query ?? '').trim();
    if (!needle) return { query: '', hits: [], partial: false, truncated: false };
    const { items: all } = await this.inventory();
    const items = excludeTasks ? all.filter(item => item.kind !== 'task') : all;
    const lower = needle.toLowerCase();
    // Titles are cut from the first message and may carry a turn-context block; the
    // closing tag is cut off anyway, so slice at the opening tag. Both search and
    // display must use the clean text, or searching hits text the user never saw.
    const cleanTitle = value => stripTurnContext(value ?? '').split(CONTEXT_OPEN)[0].trim();
    const hits = [];
    let truncated = false;
    // Title matches first: a name the user gave beats any body fragment.
    // The client may already have titles after a rename, so scope=body exists.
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
    // Bodies scan newest-modified first: looking for "what was last said" hits it early.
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
    // The seen-cutoff must be taken before reading: a reply may be appended while we
    // read, and a later timestamp would mark it seen. Non-activate reads (preview,
    // background cleanup) do not count as seen and leave readAt alone.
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
      // The latest checklist. Session state, not a message: attached to the result, not into messages.
      let latestPlan = null;
      // Plan vs triple-think rides on the adjacent user message: the tag belongs to
      // neither the answer nor the model's view — it answers “how was this asked”.
      // The mark is written before the prompt, so the user message follows it.
      let pendingMode = null;
      // Reasoning is written before the answer; hold it and attach it to the answer.
      // Same pattern as pendingMode: the marker is not a message, just a hint for the next.
      let pendingReasoning = null;
      const project = e => {
      if (e.type === 'custom' && e.customType === 'pupu-reasoning' && typeof e.data?.text === 'string') {
        // Append rather than overwrite: think, tool, think, answer; assigning would erase the earlier parts.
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
        // If the model both reacted and wrote the emoji as text, the emoji-only
        // assistant bubble duplicates the reaction: drop the bubble.
        for (let i = projected.length - 1; i > target; i -= 1) {
          if (!isEmojiOnly(projected[i].text)) break;
          projected.splice(i, 1);
        }
        projected[target] = { ...projected[target], react: { emoji: e.data.emoji } };
        return [];
      }
      if (e.type === 'custom' && e.customType === 'pupu-image' && typeof e.data?.data === 'string') {
        // Images from the assistant: like user images, the message carries only
        // type and size; the data is fetched by message id (otherwise re-sent every refresh).
        return [{ id: e.id, role: 'assistant', text: typeof e.data.caption === 'string' ? e.data.caption : '',
          images: [{ index: 0, mimeType: typeof e.data.mimeType === 'string' ? e.data.mimeType : '', bytes: e.data.data.length }],
          createdAt: e.timestamp }];
      }
      if (e.type === 'custom' && e.customType === 'pupu-dream' && typeof e.data?.text === 'string') {
        // Old-format dreams: display compatibility only; the file is not rewritten.
        return [{ id: e.id, role: 'assistant', text: e.data.text, images: [], createdAt: e.timestamp,
          dream: true }];
      }
      if (e.type === 'custom' && e.customType === interruptionType && typeof e.data?.text === 'string') {
        return [{ id: e.id, role: 'assistant', text: e.data.text, images: [], createdAt: e.timestamp }];
      }
      // Choice cards project the same way: text stays the question, options sit in
      // choice and the client renders a card — not regex-scraped out of the reply.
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
      // Drafts were once appended to user messages (fixed at the prompt side). Old
      // rows must not show them: cut at the marker and keep only what the user typed.
      const raw = stripImageDimensionNote(stripTurnContext(contentText(e.message.content)));
      const text = raw.replace(/\n*前两轮草稿（用户看不到[\s\S]*$/, '').trim() || raw.trim();
      // Historical user images carry metadata only (type, size), never base64: one
      // image is near 1MB and would be re-sent on every refresh. The data is fetched
      // by id on demand — see attachment_image.
      const images = imageBlocks(e.message.content).map((block, index) => ({
        index,
        mimeType: typeof block.mimeType === 'string' ? block.mimeType : '',
        bytes: typeof block.data === 'string' ? block.data.length : 0,
      }));
      const turnMode = e.message.role === 'user' ? pendingMode : null;
      if (e.message.role === 'user') pendingMode = null;
      // Reasoning belongs to the next answer, not the chat above: only an assistant message takes it.
      const reasoning = e.message.role === 'assistant' ? pendingReasoning : null;
      if (e.message.role === 'assistant') pendingReasoning = null;
      const scheduled = e.message.role === 'assistant' && e.message.pupuScheduled && typeof e.message.pupuScheduled === 'object'
        ? { taskId: String(e.message.pupuScheduled.taskId || ''), kind: String(e.message.pupuScheduled.kind || ''),
            title: String(e.message.pupuScheduled.title || ''), createdAt: String(e.message.pupuScheduled.createdAt || '') }
        : null;
      return [{ id: e.id, role: e.message.role, text, images, createdAt: e.timestamp,
        ...(turnMode ? { mode: turnMode } : {}), ...(reasoning ? { reasoning } : {}),
        ...(scheduled ? { scheduled } : {}) }];
      };
      manager.getBranch().forEach(e => {
        // A checklist is UI state, not conversation: record the last one and attach it.
        if (e.type === 'custom' && e.customType === 'pupu-plan' && Array.isArray(e.data?.items)) {
          latestPlan = { items: e.data.items, updatedAt: e.data.updatedAt || '' };
        }
        projected.push(...project(e));
      });
      // Image-only messages have no text and used to be dropped entirely; cards
      // likewise when the question is empty. Reactions stay attached to the user message.
      const visible = projected.filter(m => m.text.trim() || m.images.length || m.choice || m.react);
      // The other order: a tool call lands first, then the emoji-only reply. Folding
      // missed it. This pass runs after filtering — hidden entries (reasoning-only
      // assistant messages) sit in between and would break the next-item check.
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
    // One window at a time: a big session projects to tens of MB, and serialising
    // it across the process boundary froze the UI thread for hundreds of ms. The
    // window counts from the newest end (offset 0 = latest); no window = old behaviour.
    const messages = value.messages;
    const plan = value.plan;
    const total = messages.length;
    if (!window) return { id: item.id, title: item.title, kind: item.kind, messages, total, revision, plan };
    // Two ways to point: an offset from the newest end (Mac window paging up), or an
    // absolute `before` position (the phone path). Both resolve to the same [start, end).
    const limit = Math.max(0, window.limit || total);
    const anchor = window.anchor ? messages.findIndex(m => m.id === window.anchor) : -1;
    const end = anchor >= 0 ? Math.min(total, anchor + (window.alignEnd ? 1 : Math.ceil(limit / 2))) : window.before == null
      ? Math.max(0, total - Math.max(0, window.offset || 0))
      : Math.min(Math.max(0, window.before), total);
    const start = Math.max(0, end - limit);
    return { id: item.id, title: item.title, kind: item.kind, ...(window.anchor ? { windowEnd: end } : {}), messages: messages.slice(start, end), total, revision, plan };
  }
  /// A single image block, on demand, outside the message list.
  ///
  /// Locked to existing session files, never a path: the arguments are session id +
  /// message id, both validated against the index.
  async messageImage(sessionId, messageId, index = 0) {
    const { items } = await this.inventory();
    const item = items.find(s => s.id === sessionId);
    if (!item || !/^[\w-]+$/.test(sessionId)) throw new Error('SESSION_NOT_FOUND');
    const { value } = await boundSnapshot(item.path, async () => {
      const manager = SessionManager.open(item.path, this.directory, this.root);
      // Two sources: incoming messages and my pupu-image records — both through the
      // same gate (session id + message id, never a path).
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
  /// Promote an existing chat to a project, or update its folder/role. History is
  /// untouched: project identity is an index entry, no session file is moved or copied.
  async setProject(id, { root = '', brief = '', icon = null } = {}) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    const { items } = await this.inventory();
    const item = items.find(entry => entry.id === id);
    if (!item) throw new Error('SESSION_NOT_FOUND');
    // The main session dispatches, never receives: as a project it would delegate to itself.
    if (item.isDefault) throw new Error('DEFAULT_SESSION_NOT_PROJECT');
    if (item.kind === 'task') throw new Error('TASK_SESSION_READ_ONLY');
    const cleanRoot = String(root ?? '').trim();
    // A relative path resolves against the process cwd — not the folder the user picked.
    if (cleanRoot && !absoluteHostPath(cleanRoot)) throw new Error('PROJECT_ROOT_INVALID');
    const entry = { root: cleanRoot ? resolve(cleanRoot) : '', brief: String(brief ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) };
    await withIndex(this.indexPath, index => {
      const projects = { ...(index.projects || {}) };
      // No icon given (old client, folder-only change): leave it — setting a folder must not wipe an icon.
      // Only known ids are stored, so the index never holds one this build cannot draw.
      const nextIcon = icon === null
        ? String(projects[id]?.icon || '')
        : cleanProjectIcon(icon);
      if (nextIcon) entry.icon = nextIcon;
      projects[id] = entry;
      return { ...index, projects };
    });
    return { id, project: entry };
  }
  /// Pinning only moves it: content, mtime, unread and project identity stay.
  /// Unpinning removes it from the list; the rest keep their order.
  async setPinned(id, pinned) {
    if (!/^[\w-]+$/.test(id)) throw new Error('SESSION_NOT_FOUND');
    const { items } = await this.inventory();
    if (!items.some(item => item.id === id)) throw new Error('SESSION_NOT_FOUND');
    await withIndex(this.indexPath, index => {
      const list = (Array.isArray(index.pinned) ? index.pinned : []).filter(each => each !== id);
      // Newly pinned go first: the most recent is closest at hand.
      return { ...index, pinned: pinned ? [id, ...list] : list };
    });
    return { id, pinned: Boolean(pinned) };
  }
  /// Drop project identity: the session and its history stay, back to a normal chat.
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
  /// Write a task checklist into a session.
  ///
  /// A checklist belongs to the session, not the process: switching, restarting or
  /// viewing another session must not lose it. Stored as a custom entry, not a
  /// message, so it never enters model context.
  ///
  /// Called by the engine at the end of a turn, only when the list actually changed;
  /// dedupe lives with the caller because it knows what was stored last.
  async appendPlan(sessionId, items) {
    // Do not write an empty list: it only means "no list this turn", and would
    // overwrite the real previous list on the next read.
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

  /// Write a model reasoning chain into a session.
  ///
  /// The engine writes its own (it has the manager); this is for tests and offline
  /// tools. Both must use the same entry, or the projection only sees one of them.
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

  /// Write a finished scheduled task outcome into a conversation as a real assistant message.
  ///
  /// A notice card is transient and a task session is a separate log, so without this the
  /// model had no idea what the user was replying to. A persisted message is visible in the
  /// chat and becomes part of the next turn's context. Repeated calls with the same event id
  /// return the existing message instead of appending duplicates.
  async appendScheduledNotice(sessionId, payload = {}) {
    if (!/^[\w-]+$/.test(sessionId || '')) return null;
    const { items } = await this.inventory();
    const item = items.find(s => s.id === sessionId);
    if (!item || item.kind === 'task') return null;
    return appendScheduledToManager(SessionManager.open(item.path, this.directory, this.root), sessionId, payload);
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
    // Deleting an already-hidden session again succeeds: the user clicked while busy
    // (blocked), then again after — telling them "failed" would be a lie.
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
    // Idempotent: clicking the same session twice must not error.
    let alreadyHidden = false;
    await withIndex(this.indexPath, index => {
      if (index.deleted.includes(id) && id !== index.defaultId) {
        alreadyHidden = true;
        return null;
      }
      // Re-read and write inside the lock: an unlocked copy would wipe a fresh
      // deletion record.
      return {
        ...index,
        deleted: [...new Set([...index.deleted, id])],
        // A deleted session must not hold a pin slot.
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
  /// A conversation started by a channel (WeCom/Feishu) must never take over the window:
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
