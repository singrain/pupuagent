import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../harness/history.mjs';
import { CallbackInbox } from '../harness/callbacks.mjs';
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
  let result;
  if (command === 'sessions' && !args.length) result = await history.list();
  else if (command === 'notify') {
    const sessionId = option('--session'), file = option('--message-file'), id = option('--request-id');
    if (!sessionId || !file || args.length) throw new Error('USAGE: notify --session ID --message-file PATH [--request-id ID]');
    result = await inbox.enqueue({ sessionId, message: await readFile(file, 'utf8'), ...(id ? { id } : {}) });
  } else if (command === 'status' && args.length === 1) result = await inbox.status(args[0]);
  else throw new Error('USAGE: pupu sessions | notify --session ID --message-file PATH [--request-id ID] | status REQUEST_ID');
  // Receipt omits message/body; reading a reply is an explicit status operation.
  if (command === 'notify') { const { message, response, ...receipt } = result; result = receipt; }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
