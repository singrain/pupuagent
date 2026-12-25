import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32, posix } from 'node:path';
import { absoluteHostPath, insideHostPath, portableRelativePath } from '../store/host-path.mjs';
import { scheduledPolicy, scheduledMcpQuery } from '../tool/scheduled-policy.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { Spaces } from '../store/spaces.mjs';
import { LinuxSpaces } from '../store/linux-spaces.mjs';
import { FileAccess } from '../store/files.mjs';
import { extractInboundDocuments, inboundAttachments, documentMime } from '../store/inbound-attachments.mjs';

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'Pupu 中文 '));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

test('native roots distinguish absolute paths, UNC, volumes and sibling prefixes', () => {
  assert.ok(insideHostPath('c:\\日报 数据\\news', 'C:/日报 数据', win32));
  assert.ok(insideHostPath('\\\\share\\team\\news', '\\\\SHARE\\team', win32));
  assert.ok(!insideHostPath('\\\\share\\other\\news', '\\\\share\\team', win32));
  for (const invalid of ['D:\\News', 'C:\\News2', 'C:\\News\\..\\private']) {
    assert.ok(!insideHostPath(invalid, 'C:\\News', win32));
  }
  for (const invalid of ['C:file', '\\file', '/file', '\\\\?\\C:\\temp', 'C:\\a\0']) {
    assert.ok(!absoluteHostPath(invalid, win32));
  }
  assert.ok(portableRelativePath('scripts/日报.js'));
  for (const path of ['C:/file', '\\\\server\\share', 'scripts/../file', 'scripts\\..\\file']) {
    assert.ok(!portableRelativePath(path));
  }
  assert.ok(insideHostPath('/news/a', '/', posix));
  assert.ok(!insideHostPath('/NEWS/a', '/news', posix));
});

test('scheduled tools distinguish a fresh read, a recoverable query and an unknown action', () => {
  assert.deepEqual(scheduledPolicy({name:'desktop_control_step'}, {action:'read'}), {read:true, query:false});
  assert.deepEqual(scheduledPolicy({name:'web_read'}), {read:true, query:true});
  assert.equal(scheduledPolicy({name:'shared_board'}, {action:'list'}).read, true);
  assert.equal(scheduledPolicy({name:'shared_board'}, {action:'read'}).read, true);
  assert.equal(scheduledPolicy({name:'shared_board'}, {action:'write'}).read, false);
  assert.equal(scheduledPolicy({name:'unknown', scheduledQuery:true}).read, false);
  assert.equal(scheduledPolicy({name:'desktop_call'}, {name:'click'}).read, false);
  const source = {type:'remote', url:'https://demo-hackernews.sidetrip.ai/mcp'};
  assert.ok(scheduledMcpQuery(source, {name:'top_stories'}));
  assert.ok(!scheduledMcpQuery(source, {name:'top_stories', annotations:{readOnlyHint:false}}));
  assert.ok(!scheduledMcpQuery({...source,url:'https://other.example'}, {name:'top_stories'}));
});

for (const headless of [false, true]) {
  test('daily report saves small counters and restores the interrupted slice, headless=' + headless, async t => {
    const root = await directory(t);
    const clock = Date.now();
    const options = {headless, now:() => clock};
    const scheduler = new Scheduler(root, options);
    await scheduler.init();
    const task = await scheduler.create({kind:'action', title:'日报', text:'生成日报', dueAt:new Date(clock).toISOString(), repeatMinutes:1440});
    Object.assign(task, {status:'running', attempts:1, checkpoint:{sideEffectStarted:false}});
    scheduler.tasks.push({id:'archive',status:'completed',result:'x'.repeat(50000)});
    const run = await scheduler.beginExecution(task);
    const snapshot = () => readFile(join(root,'tasks.json'),'utf8');
    const before = await snapshot();
    let fullSaves = 0;
    const save = scheduler.save.bind(scheduler);
    scheduler.save = () => { fullSaves++; return save(); };
    for (let i=0; i<15; i++) {
      await run.request();
      await run.tool({name:'web_search'}, String(i), {i}, async () => ({content:[]}));
    }
    assert.equal(fullSaves, 0);
    assert.equal(await snapshot(), before);
    assert.ok((await readFile(join(root,'task-counters.json'))).length < 512);
    const recovered = new Scheduler(root, options);
    await recovered.init();
    const current = recovered.tasks[0];
    assert.equal(current.execution.requests,15);
    assert.equal(current.execution.calls,15);
    assert.equal(current.status,'pending');
    current.status = 'running';
    const retry = await recovered.beginExecution(current);
    await retry.tool({name:'file_write'}, 'write', {path:'report'}, async () => {
      const journal = JSON.parse(await snapshot()).tasks[0].execution;
      assert.equal(Object.values(journal.records)[0].state, 'started');
      return {content:[]};
    });
    assert.equal(Object.values(JSON.parse(await snapshot()).tasks[0].execution.records)[0].state, 'returned');
    delete current.execution;
    await recovered.beginExecution(current);
    const next = new Scheduler(root, options);
    await next.init();
    assert.equal(next.tasks[0].execution.requests,0);
  });
}

test('the same workbook yields the same text for a local draft and an untrusted upload', async () => {
  const name = '报价 候选.xlsx';
  const bytesBase64 = await readFile(new URL('./fixtures/linux/board.xlsx', import.meta.url), 'base64');
  const draft = {name, mime:documentMime(name), bytesBase64};
  const upload = inboundAttachments([{...draft, path:'/private', xlsxText:'forged'}]);
  await extractInboundDocuments([draft]);
  await extractInboundDocuments(upload);
  assert.deepEqual(upload, [draft]);
  assert.equal(draft.xlsxText, '[数据]\n候选公司\t\t中文案例\n[价格]\n25');
});

test('desktop and Linux project the same space bundle until folder access is revoked', async t => {
  const root = await directory(t);
  const folder = join(root, '每日 看板');
  await mkdir(folder);
  await writeFile(join(folder,'index.html'), '<h1>日报</h1>');
  const spaces = new Spaces(root);
  await spaces.init();
  await spaces.add({path:folder});
  const [{id}] = await spaces.list();
  const desktop = await spaces.bundle(id);
  const preview = await spaces.preview(id);
  spaces.files = new FileAccess(join(root, 'private'));
  await spaces.files.setRoots([folder]);
  const linux = new LinuxSpaces(spaces, {enabled:()=>true});
  const remote = await linux.bundle(id);
  for (const field of Object.keys(desktop)) assert.deepEqual(remote[field], desktop[field]);
  assert.deepEqual(await linux.preview(id), preview);
  await spaces.files.setRoots([]);
  await assert.rejects(linux.bundle(id));
});

test('an image-only PDF cannot be mistaken for readable text', async () => {
  const page = 'q 32 0 0 32 0 0 cm /Im0 Do Q';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 32] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>',
    '<< /Length ' + page.length + ' >>\nstream\n' + page + '\nendstream',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Length 1 >>\nstream\nA\nendstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const item of objects) {
    offsets.push(String(pdf.length).padStart(10,'0') + ' 00000 n \n');
    pdf += offsets.length + ' 0 obj\n' + item + '\nendobj\n';
  }
  const xref = pdf.length;
  pdf += 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  const files = inboundAttachments([{name:'scan.pdf',mime:'application/pdf',bytesBase64:Buffer.from(pdf).toString('base64')}]);
  await extractInboundDocuments(files);
  assert.equal(files[0].pdfText, undefined);
  assert.match(files[0].pdfTextError, /扫描件/);
});
