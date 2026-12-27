import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const catalog = JSON.parse(await readFile(resolve(root, 'harness/remote/remote-web/localization.json'), 'utf8'));
const locales = ['zh-Hant', 'en', 'es', 'pt', 'ja', 'ko'];
const placeholders = text => [...new Set(text.match(/\{\d+\}/g) || [])].sort();
for (const [source, entry] of Object.entries(catalog)) {
  assert.ok(Object.values(entry).every(value => typeof value === 'string'), `Non-string catalog value: ${source}`);
  for (const locale of locales) {
    assert.ok(typeof entry[locale] === 'string' && entry[locale].trim(), `${locale}: missing ${source}`);
    assert.deepEqual(placeholders(entry[locale]), placeholders(source), `${locale}: placeholders differ for ${source}`);
  }
}
async function files(path) {
  const entries = await readdir(path, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? files(resolve(path, e.name)) : resolve(path, e.name)))).flat();
}
for (const path of [...await files(resolve(root, 'lib')), resolve(root, 'macos/Runner/MainFlutterWindow.swift'), resolve(root, 'harness/remote/remote-web/app.js'), resolve(root, 'harness/remote/remote-web/boards.js'), resolve(root, 'harness/remote/remote-web/markdown.js'), ...['agent/companion.mjs', 'scheduler/scheduler.mjs', 'server.mjs', 'store/history.mjs', 'scheduler/scheduled-execution.mjs'].map(p => resolve(root, 'harness', p))]) {
  const text = await readFile(path, 'utf8');
  for (const match of text.matchAll(/\b(?:tr|PupuNative\.text)\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)) {
    const literal = match[1];
    const source = literal[0] === '"' ? JSON.parse(literal) : literal.slice(1, -1).replace(/\\(u\{[0-9a-f]+\}|u[0-9a-f]{4}|n|r|t|'|"|\\|\$)/gi, (_, escape) => {
      if (escape.startsWith('u')) return String.fromCodePoint(parseInt(escape.replace(/[u{}]/gi, ''), 16));
      return { n: '\n', r: '\r', t: '\t' }[escape] ?? escape;
    });
    assert.ok(catalog[source], `${path}: uncatalogued ${source}`);
  }
}
console.log(`${Object.keys(catalog).length} messages: all six translations and placeholders verified`);
