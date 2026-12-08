import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../harness/store/history.mjs';
import { CallbackInbox } from '../harness/channels/callbacks.mjs';
import { CodexOutbox } from '../harness/channels/codex-outbox.mjs';
const args = process.argv.slice(2), command = args.shift();
function option(name) {
  const index = args.indexOf(name); if (index < 0) return;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`MISSING_VALUE: ${name}`);
  const [, value] = args.splice(index, 2); return value;
}
try {
  const root = option('--data-root') || join(homedir(), 'Library/Containers/com.personalagent.pupu/Data/Library/Application Support/Pupu');
  const history = new SessionHistory(root);
  const resolveSession = id => history.target(id);
  const inbox = new CallbackInbox(root, { resolveSession });
  const outbox = new CodexOutbox(root);
  let result;
  if (command === 'sessions' && !args.length) result = await history.list();
  else if (command === 'notify') {
    const sessionId = option('--session'), file = option('--message-file'), id = option('--request-id');
    const mode = option('--mode') || 'notice', workspace = option('--workspace');
    if (mode === 'repair' && (await outbox.route()).sessionId !== sessionId) throw new Error('REPAIR_ROUTE_MISMATCH');
    if (!sessionId || !file || args.length) throw new Error('USAGE: notify --session ID --message-file PATH [--request-id ID] [--mode notice|repair --workspace ABS_PATH]');
    result = await inbox.enqueue({ sessionId, mode, workspace, message: await readFile(file, 'utf8'), ...(id ? { id } : {}) });
  } else if (command === 'status' && args.length === 1) result = await inbox.status(args[0]);
  else if (command === 'bind-codex') {
    const thread = option('--thread'), session = option('--session');
    if (!thread || !session || args.length) throw new Error('USAGE: bind-codex --thread UUID --session ID');
    await history.target(session); result = await outbox.bind(thread, session);
  } else if (command === 'codex-inbox') {
    const thread = option('--thread');
    if (!thread || args.length) throw new Error('USAGE: codex-inbox --thread UUID');
    result = await outbox.pending(thread);
  } else if (command === 'codex-status' && args.length === 1) {
    result = await outbox.deliveryStatus(args[0]);
  } else if (command === 'ack-codex') {
    const thread = option('--thread'), id = option('--request-id');
    if (!thread || !id || args.length) throw new Error('USAGE: ack-codex --thread UUID --request-id ID');
    result = await outbox.ack(thread, id);
  } else throw new Error('USAGE: pupu sessions | notify | status ID | bind-codex | codex-inbox | codex-status ID | ack-codex');
  // Receipt omits message/body; reading a reply is an explicit status operation.
  if (command === 'notify') { const { message, response, ...receipt } = result; result = receipt; }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
