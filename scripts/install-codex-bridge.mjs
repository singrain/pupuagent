import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = join(homedir(), 'Library/Containers/com.personalagent.pupu/Data/Library/Application Support/Pupu');
const route = JSON.parse(await readFile(join(dataRoot, 'codex-callback/route.json'), 'utf8'));
if (route.threadId !== process.env.CODEX_THREAD_ID) throw Error('INSTALL_ONLY_FROM_BOUND_CODEX_THREAD');
const runtime = join(project, '.dev/codex-bridge'), stateRoot = join(runtime, 'deliveries');
await mkdir(stateRoot, { recursive: true, mode: 0o700 });
const configPath = join(runtime, 'config.json');
const config = { ...route, cwd: project, dataRoot, stateRoot, socketPath: join(homedir(), '.codex/ipc/ipc.sock') };
await writeFile(`${configPath}.tmp`, JSON.stringify(config, null, 2), { mode: 0o600 }); await rename(`${configPath}.tmp`, configPath);
const label = 'com.personalagent.pupu.codex-bridge';
const plistPath = join(homedir(), 'Library/LaunchAgents', `${label}.plist`);
await mkdir(dirname(plistPath), { recursive: true });
const escape = value => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${[process.execPath, join(project,'scripts/pupu-codex-bridge.mjs'), configPath].map(value=>`<string>${escape(value)}</string>`).join('')}</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${'/dev/null'}</string>
<key>StandardErrorPath</key><string>${'/dev/null'}</string>
</dict></plist>`;
await writeFile(`${plistPath}.tmp`, plist, { mode: 0o600 }); await rename(`${plistPath}.tmp`, plistPath);
const domain = `gui/${process.getuid()}`;
try { execFileSync('/bin/launchctl',['bootout',`${domain}/${label}`],{stdio:'ignore'}); } catch { /* First installation has no previous service. */ }
// bootout can return before the old job has released its registration.
for (let attempt = 0; ; attempt++) {
  try { execFileSync('/bin/launchctl',['bootstrap',domain,plistPath],{stdio:'pipe'}); break; }
  catch (error) { if (attempt >= 3) throw error; await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1))); }
}
console.log(JSON.stringify({label,threadId:route.threadId,sessionId:route.sessionId,mode:'filesystem-events',configPath}));
