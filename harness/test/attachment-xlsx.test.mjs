import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inlineTextAttachments, undeliverableAttachments} from '../agent/pi-engine.mjs';

// Excel workbooks are carried the same way Word documents are: the desktop app reads the cells out
// of the file and the engine only carries what it was given. These guard both halves — cells that
// were read get inlined, and a workbook with nothing readable is explained per item.

const SHEET_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sheetItem(extra = {}) {
  return {
    id: 'att-sheet',
    name: '10月买量汇总.xlsx',
    mime: SHEET_MIME,
    bytesBase64: Buffer.from('PK\u0003\u0004 sheet bytes', 'utf8').toString('base64'),
    ...extra,
  };
}

test('an Excel workbook contributes the cells that were read out of it', () => {
  const body = '国家\t消耗\tCPI\n墨西哥\t1309.86\t0.0532\n巴西\t2061.78\t0.0514';
  const inline = inlineTextAttachments([sheetItem({xlsxText: body})]);
  assert.equal(inline.length, 1);
  assert.match(inline[0].text, /\.xlsx（Excel 提取的文字）/);
  assert.ok(inline[0].text.includes('墨西哥\t1309.86'), 'the cells travel with the message');
});

test('a workbook named .xlsx is recognised even without the exact mime', () => {
  const inline = inlineTextAttachments([sheetItem({mime: 'application/octet-stream', xlsxText: 'A1\tB1'})]);
  assert.equal(inline.length, 1, 'the extension alone is enough to carry the text');
});

test('a workbook with nothing readable is explained, not silently dropped', () => {
  const refused = undeliverableAttachments(
    [sheetItem({xlsxTextError: '本机解析不了这个 Excel 文件（可能已损坏或加密）'})],
    false,
  );
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason, /Excel/);
  assert.match(refused[0].reason, /损坏/);
});

test('the same workbook is never both delivered and refused', () => {
  const item = sheetItem({xlsxText: 'A1', xlsxTextError: '不该同时出现'});
  const inline = inlineTextAttachments([item]);
  const refused = undeliverableAttachments([item], false);
  assert.equal(inline.length + refused.length, 1);
});

test('Mac picker and paired web read prefixed, default and sparse worksheet XML alike',
  {skip: process.platform !== 'darwin'}, async t => {
    const {execFileSync} = await import('node:child_process');
    const {mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync} = await import('node:fs');
    const {tmpdir} = await import('node:os');
    const {join} = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'pupu-xlsx-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    mkdirSync(join(dir, 'xl/worksheets'), {recursive: true});
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    writeFileSync(join(dir, 'xl/sharedStrings.xml'),
      `<x:sst xmlns:x="${ns}"><x:si><x:r><x:t>应</x:t></x:r><x:r><x:t>用</x:t></x:r></x:si></x:sst>`);
    writeFileSync(join(dir, 'xl/worksheets/sheet1.xml'),
      `<x:worksheet xmlns:x="${ns}"><x:sheetData><x:row><x:c r="A1" t="s"><x:v>0</x:v></x:c>
      <x:c r="C1"><x:v>42</x:v></x:c></x:row></x:sheetData></x:worksheet>`);
    writeFileSync(join(dir, 'xl/worksheets/sheet2.xml'),
      `<worksheet xmlns="${ns}"><sheetData><row><c t="inlineStr"><is><t>备注</t></is></c></row></sheetData></worksheet>`);
    execFileSync('/usr/bin/zip', ['-qr', 'book.xlsx', 'xl'], {cwd: dir});

    // Run the production readers without launching Flutter or requiring a signing identity.
    const source = readFileSync(new URL('../../macos/Runner/MainFlutterWindow.swift', import.meta.url), 'utf8');
    const readers = source.slice(source.indexOf('  static func spreadsheetExtraction('), source.indexOf('  /// PDF text'));
    writeFileSync(join(dir, 'read.swift'), `import Foundation
enum PupuNative { static func text(_ s: String) -> String { s } }
enum Reader {
  static let maxPdfTextBytes = 8388608
  ${readers}
}
let data = try Data(contentsOf: URL(fileURLWithPath: "book.xlsx"))
let results = [Reader.spreadsheetExtraction(data), Reader.remoteWorkbook(data)]
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: results))
`);
    const results = JSON.parse(execFileSync('/usr/bin/swift', ['read.swift'], {cwd: dir}));
    const expected = {xlsxText: '=== sheet1 ===\n应用\t\t42\n=== sheet2 ===\n备注'};
    assert.deepEqual(results, [expected, expected]);
  });
