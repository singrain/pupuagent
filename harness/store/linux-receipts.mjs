import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

// Keep old idempotency keys off the hot polling path. A phone can retry its
// original request long after the corresponding receipt left the live window.
export class LinuxReceipts {
  constructor(root) {
    this.db = new DatabaseSync(join(root,'remote-receipts.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, device TEXT NOT NULL, fingerprint TEXT NOT NULL, runId TEXT NOT NULL) WITHOUT ROWID');
    this.db.exec('CREATE INDEX IF NOT EXISTS receipts_device ON receipts(device)');
    this.insert = this.db.prepare('INSERT OR IGNORE INTO receipts VALUES (?,?,?,?)');
    this.lookup = this.db.prepare('SELECT fingerprint,runId FROM receipts WHERE id=?');
  }
  get(key) { return this.lookup.get(key); }
  compact(bridge) {
    const batch = [];
    for (const [key,op] of bridge.operations) {
      if (bridge.operations.size - batch.length <= 128) break;
      if (op.ended && !bridge.admissions.has(key)) batch.push([key,op]);
    }
    this.db.exec('BEGIN');
    try {
      for (const [key,op] of batch) this.insert.run(key,op.deviceId,op.fingerprint,op.runId);
      const forgotten = this.db.prepare('DELETE FROM receipts WHERE device=?');
      for (const {device} of this.db.prepare('SELECT DISTINCT device FROM receipts').all()) {
        if (!bridge.deviceById(device)) forgotten.run(device);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    for (const [key] of batch) bridge.operations.delete(key);
  }
  close() { this.db.close(); }
}
