import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { containsSecret } from '../store.mjs';

// Only a single desktop composer can be in flight. Never replay a draft as a command.
export class ForegroundSend {
  constructor(root) {
    this.file = join(root, 'pending-desktop-send.json');
    this.active = join(root, 'active-session.json');
  }

  session() {
    try { return JSON.parse(readFileSync(this.active,'utf8')).path; }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }

  begin(request) {
    const text = request.message;
    if (typeof text !== 'string' || !text.trim() || text.length > 16000 ||
        request.attachments?.length || request.spaceContext || containsSecret(text) ||
        /Bearer\s+\S+|pupu1\.|"private_key"|\b(?:api[_-]?key|token|authorization)\s*[:=]/i.test(text)) return;
    const temporary = this.file + '.' + randomUUID();
    try {
      const data = {session:this.session(), text, at:Date.now()};
      writeFileSync(temporary,JSON.stringify(data),{mode:0o600,flag:'wx'});
      renameSync(temporary,this.file);
      const token = this.token = randomUUID();
      return () => {
        if (this.token !== token) return;
        this.token = null;
        try { unlinkSync(this.file); } catch {}
      };
    } catch {
      try { unlinkSync(temporary); } catch {}
    }
  }

  recover() {
    try {
      const data = JSON.parse(readFileSync(this.file,'utf8'));
      if (data.session !== this.session() || Date.now()-data.at > 86400000 ||
          typeof data.text !== 'string' || containsSecret(data.text)) return;
      return data.text;
    } catch { return; }
    finally { try { unlinkSync(this.file); } catch {} }
  }
}
