#!/usr/bin/env node
//
// Dart-to-Swift channel contract check.
//
// Why: `_native('desktopPermissionHelp')` goes through pupu/desktop while the case was
// only registered on pupu/data. Each side looked fine and nothing failed to compile; only
// clicking revealed it (and _native swallowed the exception). This script matches calls
// against registered cases and turns red before anyone clicks.
//
// Static comparison only: no app, no native test environment.

import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const swiftFile = join(root, 'macos/Runner/MainFlutterWindow.swift');

async function dartSources() {
  const files = [];
  async function walk(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const full = join(path, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.dart')) files.push(full);
    }
  }
  await walk(join(root, 'lib'));
  return files;
}

// Dart side: build a variable->channel map from `static const _data = MethodChannel('pupu/x')`,
// then collect `var.invokeMethod<...>('method')`. `_native(...)` wraps _desktop, so its call
// sites count toward pupu/desktop too.
function dartCalls(sources) {
  const varToChannel = new Map();
  const calls = new Map(); // `${channel}|${method}` -> Set(file)
  const add = (channel, method, file) => {
    const key = `${channel}|${method}`;
    if (!calls.has(key)) calls.set(key, new Set());
    calls.get(key).add(file);
  };

  for (const { file, text } of sources) {
    for (const m of text.matchAll(/(?:static\s+const|final|const)\s+(_?\w+)\s*=\s*(?:const\s+)?MethodChannel\(\s*'([^']+)'/g)) {
      varToChannel.set(m[1], m[2]);
    }
  }
  // The channel the _native wrapper actually uses.
  let nativeChannel = null;
  for (const { text } of sources) {
    const m = text.match(/Future<void> _native\([^)]*\)[^{]*\{([\s\S]*?)\n  \}/);
    if (m) {
      const inner = m[1].match(/(\w+)\.invokeMethod/);
      if (inner) nativeChannel = varToChannel.get(inner[1]) ?? null;
    }
  }

  for (const { file, text } of sources) {
    // Variable call
    for (const m of text.matchAll(/(\w+)\.invokeMethod<[^>]*>\(\s*'([^']+)'/g)) {
      const channel = varToChannel.get(m[1]);
      if (channel) add(channel, m[2], file);
    }
    // Inline: const MethodChannel('pupu/x').invokeMethod<...>('y')
    for (const m of text.matchAll(/MethodChannel\(\s*'([^']+)'\s*\)\s*\.invokeMethod<[^>]*>\(\s*'([^']+)'/g)) {
      add(m[1], m[2], file);
    }
    // _native('y') wrapper
    if (nativeChannel) {
      for (const m of text.matchAll(/_native\(\s*'([^']+)'/g)) {
        add(nativeChannel, m[1], file);
      }
    }
  }
  return { calls, nativeChannel };
}

// Swift side: the first setMethodCallHandler after each FlutterMethodChannel belongs to it;
// balance braces from the handler's { to cut the body, then read its case "xxx".
function swiftCases(source) {
  const decls = [...source.matchAll(/FlutterMethodChannel\(name:\s*"([^"]+)"/g)]
    .map(m => ({ name: m[1], at: m.index }));
  const byChannel = new Map();
  for (const decl of decls) {
    const handlerAt = source.indexOf('setMethodCallHandler', decl.at);
    if (handlerAt < 0) continue;
    const nextDecl = decls.find(d => d.at > decl.at);
    if (nextDecl && nextDecl.at < handlerAt) continue;

    const braceAt = source.indexOf('{', handlerAt);
    if (braceAt < 0) continue;
    let depth = 0;
    let i = braceAt;
    for (; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    const body = source.slice(braceAt, i + 1);
    const set = byChannel.get(decl.name) ?? new Set();
    for (const m of body.matchAll(/case\s+"([^"]+)":/g)) set.add(m[1]);
    byChannel.set(decl.name, set);
  }
  return byChannel;
}

const sources = await Promise.all(
  (await dartSources()).map(async file => ({ file: file.replace(root + '/', ''), text: await readFile(file, 'utf8') })),
);
const { calls, nativeChannel } = dartCalls(sources);
const channels = swiftCases(await readFile(swiftFile, 'utf8'));
const all = new Set();
for (const set of channels.values()) for (const m of set) all.add(m);

const problems = [];
for (const [key, files] of calls) {
  const [channel, method] = key.split('|');
  const where = [...files].join(', ');
  if (!all.has(method)) {
    problems.push(`${method}：Dart 在 ${channel} 上调用，Swift 里没有任何通道注册它（${where}）`);
  } else if (!channels.get(channel)?.has(method)) {
    const elsewhere = [...channels.entries()].filter(([, set]) => set.has(method)).map(([name]) => name);
    problems.push(`${method}：Dart 在 ${channel} 上调用，那个通道没有它（只出现在 ${elsewhere.join(', ')}）（${where}）`);
  }
}

if (problems.length) {
  console.error('通道契约对不上：');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('\n要么把 case 加到对应通道，要么改 Dart 走正确的通道。');
  process.exit(1);
}

const summary = [...channels.entries()].map(([name, set]) => `${name} ${set.size} 个`).join('，');
console.log(`通道契约一致：Dart 用了 ${calls.size} 处调用（_native 走 ${nativeChannel ?? '?'}），Swift 注册 ${summary}`);
