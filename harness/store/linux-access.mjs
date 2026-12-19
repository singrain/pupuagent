import { createHash, randomUUID } from 'node:crypto';
import { join, relative } from 'node:path';
import { readJson, writeJson } from '../store.mjs';
import { tr } from '../localization.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Grants belong to a binding, a specific mounted directory and an access mode.
// Never persist the command body, which may include an inline credential.
export class LinuxAccess {
  constructor(files, authority) {
    this.files = files;
    this.authority = authority;
    this.path = join(files.data, 'linux-access.json');
    this.queue = Promise.resolve();
    this.revision = 0;
    this.active = new Set();
  }

  async init() {
    const state = await readJson(this.path, { grants:[], events:[] });
    this.grants = state.grants.filter(g => this.files.identities.get(g.root) === g.identity && g.identity);
    this.events = state.events;
    return this;
  }

  serialize(fn) {
    this.queue = this.queue.catch(() => {}).then(fn);
    return this.queue;
  }

  async save(event, grants = this.grants) {
    const events = [{ at:Date.now(), ...event }, ...this.events].slice(0, 100);
    await writeJson(this.path, { grants, events });
    this.grants = grants;
    this.events = events;
  }

  snapshot() {
    return { roots:this.files.roots, parents:this.files.parents, events:this.events,
      grants:this.grants.map(({id, root, mode, channel}) => ({id, root, mode, channel})) };
  }

  manage(body, authorized) {
    return this.serialize(async () => {
      if (!authorized()) throw Error('ADMIN_REQUIRED');
      const { action, id, path } = body;
      if (action === 'list') return this.snapshot();
      if (action === 'revoke') {
        const grant = this.grants.find(g => g.id === id);
        if (!grant) throw Error('WORKSPACE_INVALID');
        await this.save({action, root:grant.root, mode:grant.mode}, this.grants.filter(g => g.id !== id));
        this.revision++;
        for (const job of this.active) if (job.grant === id) job.cancel.abort();
      } else if (action === 'add' || action === 'remove') {
        if (this.active.size) throw Error('WORKSPACE_BUSY');
        const root = await this.files.change(action, path, authorized);
        this.revision++;
        await this.save({action, root}, this.grants.filter(g => g.root !== root));
      } else throw Error('WORKSPACE_INVALID');
      return this.snapshot();
    });
  }

  async execute({root, mode, cwd, command, reason}, signal, run) {
    const access = this.authority();
    if (!access?.authorized() || !access.owner) throw Error('ADMIN_REQUIRED');
    const owner = digest(access.owner);
    const identity = this.files.identities.get(root);
    const channel = access.channel || 'web';
    const revision = this.revision;
    const canTrust = mode !== 'install';
    const held = canTrust && this.grants.find(g => g.owner === owner && g.identity === identity && g.root === root && g.mode === mode);
    const program = /^(node|python3|npm|pip|wc|ls|pwd|sha256sum|cat|mkdir|echo|git|sh|bash)(?: |$)/.exec(command)?.[1];
    const event = {root, channel, mode, program, cwd:relative(root,cwd) || '.', fingerprint:digest(command).slice(0,12)};
    const scope = mode === 'install' ? tr('仅本次联网下载依赖，不执行安装脚本。')
      : mode === 'write' ? tr('允许在整个目录内读写和执行命令，不联网。') : tr('允许在整个目录内只读执行命令，不联网。');
    const detail = [scope, root, cwd, command, reason].join('\n\n');
    const decision = held || await access.confirm(tr('确认这次操作'), detail, canTrust, tr('始终允许此文件夹'));
    const job = {cancel:new AbortController(), grant:held?.id};
    const combined = signal ? AbortSignal.any([signal,job.cancel.signal]) : job.cancel.signal;
    await this.serialize(async () => {
      combined.throwIfAborted();
      if (revision !== this.revision || !access.authorized() || !identity ||
          this.files.identities.get(root) !== identity) throw Error('WORKSPACE_CHANGED');
      if (!held && decision !== true && decision !== 'always') {
        await this.save({...event,action:'denied'});
        throw Error('未获本次授权，命令未执行。');
      }
      if (this.active.size) throw Error('WORKSPACE_BUSY');
      let grants = this.grants;
      if (canTrust && decision === 'always') {
        job.grant = randomUUID();
        grants = [...grants,{ id:job.grant, owner, channel, identity, root, mode }];
      }
      await this.save({...event,action:held ? 'trusted' : job.grant ? 'allow' : 'once'}, grants);
      this.active.add(job);
    });
    let exitCode = -1;
    try {
      if (!access.authorized()) throw Error('ADMIN_REQUIRED');
      const result = await run(combined);
      exitCode = result.exitCode;
      return result;
    } finally {
      this.active.delete(job);
      await this.serialize(() => this.save({...event,action:'finish',exitCode}));
    }
  }
}
