import { mkdir, lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeJson } from '../store.mjs';

export class LinuxSpaces {
  constructor(spaces, center, scheduler) {
    this.spaces = spaces;
    this.center = center;
    this.scheduler = scheduler;
    this.tail = Promise.resolve();
  }

  check(authorized) {
    if (!authorized() || this.center.changing || !this.center.enabled('spaces') ||
        !this.center.enabled('files')) throw Error('SPACE_UNAVAILABLE');
  }

  async target(id, authorized) {
    this.check(authorized);
    const item = this.spaces.find(id);
    if (!item) throw Error('SPACE_UNAVAILABLE');
    const entry = await this.spaces.files.guard(join(item.path, 'index.html'));
    if (!(await lstat(entry)).isFile()) throw Error('SPACE_UNAVAILABLE');
    this.check(authorized);
    if (this.spaces.find(id) !== item) throw Error('SPACE_UNAVAILABLE');
    return item;
  }

  async state(id) {
    try { return JSON.parse(await readFile(join(this.spaces.root, 'space-' + id + '.json'), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { storageRevision:0, storage:[] };
    }
  }

  async preview(id) {
    await this.target(id, () => true);
    return this.spaces.preview(id);
  }

  async bundle(id) {
    const item = await this.target(id, () => true);
    const page = await this.spaces.bundle(id);
    const state = await this.state(item.id);
    await this.target(id, () => true);
    const manifest = await this.spaces.manifest(item.path);
    return { ...page, ...state, taskIds: manifest?.tasks || [] };
  }

  // Serialize the revision check with the atomic replacement across paired browsers.
  request(body, authorized) {
    const operation = this.tail.then(() => this.apply(body, authorized));
    this.tail = operation.catch(() => {});
    return operation;
  }

  async apply(body, authorized) {
    this.check(authorized);
    const { action, spaceId, storage, taskId } = body;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0,80) : '';
    const registry = this.spaces;
    if (action === 'create' || action === 'import') {
      let path = body.path;
      if (action === 'create') {
        if (!title || typeof body.html !== 'string' || !body.html.trim() ||
            Buffer.byteLength(body.html) > 160 * 1024) throw Error('SPACE_INVALID');
        path = await registry.files.guard('space-' + randomUUID(), true);
        this.check(authorized);
        await mkdir(path, {mode:0o700});
        await writeFile(join(path,'index.html'), body.html, {flag:'wx',mode:0o600});
      } else if (typeof path !== 'string' || !path.trim()) throw Error('SPACE_INVALID');
      this.check(authorized);
      const result = await registry.add({path,title});
      if (!result.ok) throw Error(result.error);
      return {spaceId:result.item.id};
    }
    if (action === 'remove') {
      if (!(await registry.remove(spaceId)).ok) throw Error('SPACE_UNAVAILABLE');
      return {ok:true};
    }
    const item = await this.target(spaceId, authorized);
    if (action === 'update' && title && typeof body.pinned === 'boolean' && typeof body.icon === 'string') {
      await registry.updateDisplay(item, {title, pinned:body.pinned, icon:body.icon.slice(0,40)});
      return { spaceId };
    }
    if (action === 'trigger' && body.confirmed === true) {
      const manifest = await registry.manifest(item.path);
      this.check(authorized);
      if (!this.center.enabled('scheduler') || !manifest?.tasks.includes(taskId) ||
          registry.find(spaceId) !== item) throw Error('SPACE_TASK_DENIED');
      const result = await this.scheduler.trigger(taskId);
      if (!result.ok) throw Error('SPACE_TASK_DENIED');
      return {ok:true};
    }
    if (action === 'save') {
      if (!Array.isArray(storage) || storage.length > 512 ||
          !storage.every(p => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'string')) ||
          new Map(storage).size !== storage.length || Buffer.byteLength(JSON.stringify(storage)) > 160 * 1024)
        throw Error('SPACE_QUOTA');
      const state = await this.state(item.id);
      const { storageRevision } = state;
      // A lost acknowledgement must not make the browser overwrite a later edit.
      if (storageRevision !== body.storageRevision) {
        if (body.retry === true && storageRevision === body.storageRevision + 1 &&
            JSON.stringify(state.storage) === JSON.stringify(storage)) {
          await this.target(spaceId, authorized);
          return {storageRevision};
        }
        throw Error('SPACE_CONFLICT');
      }
      await this.target(spaceId, authorized);
      const next = storageRevision + 1;
      await writeJson(join(registry.root, 'space-' + item.id + '.json'), {storageRevision:next,storage});
      return { storageRevision:next };
    }
    throw Error('SPACE_INVALID');
  }
}
