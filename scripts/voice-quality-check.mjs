#!/usr/bin/env node
// Deterministic check for the Swift endpointing rules used by Live standard
// voice. It extracts the pure PupuVoiceEndpointing struct from the app source
// and runs real Swift assertions, so changing a threshold or a dangling-word
// rule without updating the behaviour turns this red.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = readFileSync(join(root, 'macos/Runner/MainFlutterWindow.swift'), 'utf8');
const begin = source.indexOf('// VOICE_ENDPOINTING_BEGIN');
const end = source.indexOf('// VOICE_ENDPOINTING_END');
if (begin < 0 || end < 0 || end <= begin) {
  console.error('voice-quality-check: endpointing markers missing in MainFlutterWindow.swift');
  process.exit(1);
}
const struct = source.slice(begin, end);

const harness = `import Foundation

var failures = 0
func check(_ name: String, _ got: Bool, _ want: Bool) {
  if got != want {
    failures += 1
    fputs("FAIL \\(name): got \\(got), want \\(want)\\n", stderr)
  }
}

func end(_ silent: TimeInterval, _ changed: TimeInterval, _ text: String, _ duration: TimeInterval = 1.5) -> Bool {
  PupuVoiceEndpointing.shouldEnd(silentSeconds: silent, sinceTextChange: changed, transcript: text, utteranceDuration: duration)
}

check("quiet mid sentence", end(0.4, 2, "打开设置"), false)
check("complete sentence ends quickly", end(0.6, 2, "打开设置"), true)
check("pause punctuation waits", end(0.7, 2, "帮我看看这个，"), false)
check("pause punctuation eventually ends", end(1.5, 2, "帮我看看这个，"), true)
check("chinese dangling word waits", end(0.8, 2, "先打开设置然后"), false)
check("chinese dangling word eventually ends", end(1.5, 1.0, "先打开设置然后", 2.5), true)
check("english dangling word waits", end(0.8, 2, "open the settings and"), false)
check("english complete sentence ends", end(0.6, 2, "open the settings"), true)
check("still-changing transcript waits to settle", end(0.7, 0.2, "打开设置"), false)
check("settled transcript ends", end(0.8, 1.0, "打开设置"), true)
check("question mark is complete", end(0.6, 2, "这个怎么用？"), true)
check("trailing ellipsis waits", end(0.8, 2, "我想想..."), false)
check("utterance cap ends", end(0.1, 2, "帮我看看这个，", 20.5), true)

if failures > 0 { exit(1) }
print("voice-quality-check: 13 endpointing cases passed")
`;

const work = mkdtempSync(join(tmpdir(), 'pupu-voicecheck-'));
try {
  const file = join(work, 'main.swift');
  const binary = join(work, 'voicecheck');
  writeFileSync(file, `${harness}\n${struct}\n`);
  execFileSync('xcrun', ['swiftc', file, '-o', binary], { stdio: 'inherit' });
  execFileSync(binary, { stdio: 'inherit' });
} finally {
  rmSync(work, { recursive: true, force: true });
}
