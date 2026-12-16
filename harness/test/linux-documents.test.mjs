import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {extractDocument} from '../store/linux-documents.mjs';

test('Linux Office extraction follows workbook order, shared strings, sparse cells and Word paragraphs',async()=>{
  const extract = async name => extractDocument({kind:name.split('.').pop(),
    bytesBase64:await readFile(new URL('./fixtures/linux/'+name,import.meta.url),'base64')});
  assert.equal((await extract('board.xlsx')).xlsxText,'[数据]\n候选公司\t\t中文案例\n[价格]\n25');
  assert.equal((await extract('notes.docx')).docxText,'Pupu & Linux\n测试正文');
  const {pdfText} = await extract('document.pdf');
  assert.match(pdfText,/Linux PDF/);
  assert.match(pdfText,/IMPORTANT_BODY/);
});
test('Broken attachments have a refusal reason and cannot supply their own extraction',async()=>{
  for(const kind of ['xlsx','docx','pdf']) {
    const bad=await extractDocument({kind,bytesBase64:'YmFk', [kind+'Text']:'untrusted'});
    assert.ok(bad[kind+'TextError']);
    assert.ok(!bad[kind+'Text']);
  }
});
