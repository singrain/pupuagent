import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { posix } from 'node:path';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';

const maxText = 2_000_000;
const errors = {
  large:'解压后的内容过大，请拆分后重试',
  empty:'没有可提取的文字，扫描件可以改发图片',
  invalid:'文件损坏、加密或格式不受支持',
  timeout:'解析超时，请拆分后重试',
};

// Only bytes from the upload enter the worker. Do not extract files onto disk,
// follow external relationships, or evaluate workbook formulas.
export async function extractDocument({kind, bytesBase64}) {
  if (!['pdf','docx','xlsx'].includes(kind)) throw Error('ATTACHMENT_INVALID');
  if (typeof bytesBase64 !== 'string' || bytesBase64.length > 4 * Math.ceil(10 * 1024 * 1024 / 3)) {
    return { [kind+'TextError']:errors.large };
  }
  const worker = new Worker(new URL(import.meta.url), {
    workerData:{kind, bytes:Buffer.from(bytesBase64,'base64')}, execArgv:[],
    resourceLimits:{maxOldGenerationSizeMb:128}, stdout:true, stderr:true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  try {
    const result = await new Promise(resolve => {
      const timer = setTimeout(() => resolve({error:'timeout'}), 15000);
      worker.once('message', resolve);
      worker.once('error', () => resolve({error:'invalid'}));
      worker.once('exit', () => { clearTimeout(timer); resolve({error:'invalid'}); });
    });
    return result.text ? { [kind+'Text']:result.text } : { [kind+'TextError']:errors[result.error] || errors.invalid };
  } finally { await worker.terminate(); }
}

function xml(source, {open, close, text}) {
  if (!source) throw Error('invalid');
  const parser = new SaxesParser();
  const stack = [];
  parser.on('doctype', () => { throw Error('invalid'); });
  parser.on('opentag', tag => {
    const name = tag.name.split(':').at(-1);
    if (stack.length > 128) throw Error('large');
    stack.push(name);
    open?.(name, tag.attributes);
  });
  const add = value => text?.(stack.at(-1), value);
  parser.on('text', add);
  parser.on('cdata', add);
  parser.on('closetag', () => close?.(stack.pop()));
  parser.write(source).close();
}

async function office(bytes, kind) {
  const zip = await fromBufferPromise(bytes, {lazyEntries:true, autoClose:false});
  try {
    if (zip.entryCount > 4096) throw Error('large');
    const entries = new Map();
    for await (const entry of zip.eachEntry()) entries.set(entry.fileName, entry);
    let budget = 32 * 1024 * 1024;
    async function read(name) {
      const entry = entries.get(name);
      if (!entry || entry.isEncrypted()) throw Error('invalid');
      if (entry.uncompressedSize > budget) throw Error('large');
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        budget -= chunk.length;
        if (budget < 0) throw Error('large');
        chunks.push(chunk);
      }
      return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    }
    let output = '';
    function append(value) {
      if (output.length + value.length > maxText) throw Error('large');
      output += value;
    }
    if (kind === 'docx') {
      xml(await read('word/document.xml'), {
        text(name,value) { if (name === 't') append(value); },
        close(name) {
          if (['p','br','cr','tr'].includes(name)) append('\n');
          if (name === 'tab' || name === 'tc') append('\t');
        },
      });
      return output;
    }

    const shared = [], sheets = [], paths = new Map();
    if (entries.has('xl/sharedStrings.xml')) {
      let rich = '';
      xml(await read('xl/sharedStrings.xml'), {
        open(name) { if (name === 'si') rich = ''; },
        text(name,value) { if (name === 't') rich += value; },
        close(name) { if (name === 'si') shared.push(rich); },
      });
    }
    // Older exports can omit both workbook indexes. Never guess if only one
    // index is missing, since that can silently reorder a damaged workbook.
    if (!entries.has('xl/workbook.xml') && !entries.has('xl/_rels/workbook.xml.rels')) {
      for (const path of [...entries.keys()].sort((a,b) => a.localeCompare(b, 'en', { numeric:true }))) {
        const name = /^xl\/worksheets\/(sheet\d+)\.xml$/.exec(path)?.[1];
        if (name) sheets.push({name, path});
      }
      if (!sheets.length) throw Error('invalid');
    } else {
      xml(await read('xl/_rels/workbook.xml.rels'), {
        open(name, attrs) {
          if (name !== 'Relationship' || attrs.TargetMode === 'External' || !attrs.Target) return;
          const path = posix.resolve('/xl', attrs.Target).slice(1);
          if (/^xl\/worksheets\/[^/]+\.xml$/.test(path)) paths.set(attrs.Id,path);
        },
      });
      xml(await read('xl/workbook.xml'), {
        open(name, attrs) {
          if (name === 'sheet') sheets.push({name:attrs.name, path:paths.get(attrs['r:id'])});
        },
      });
    }
    let populated = false;
    for (const sheet of sheets) {
      append('[' + sheet.name + ']\n');
      let cell, value, formula, column;
      xml(await read(sheet.path), {
        open(name, attrs) {
          if (name === 'row') column = 0;
          if (name === 'c') { cell = attrs; value = formula = ''; }
        },
        text(name,data) {
          if (name === 't' || name === 'v') value += data;
          if (name === 'f') formula += data;
        },
        close(name) {
          if (name === 'row') append('\n');
          if (name !== 'c') return;
          const letters = cell.r?.match(/^[A-Z]+/)?.[0];
          const index = letters ? [...letters].reduce((n,c) => n*26 + c.charCodeAt(0)-64, 0) : column+1;
          if (index > 16384 || index <= column) throw Error('invalid');
          append('\t'.repeat(index - Math.max(1,column)));
          column = index;
          if (cell.t === 's') {
            if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw Error('invalid');
            value = shared[Number(value)];
          } else if (cell.t === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
          if (!value && formula) value = '=' + formula;
          if (value.trim()) populated = true;
          append(value);
        },
      });
    }
    return populated ? output : '';
  } finally { zip.close(); }
}

async function pdf(bytes) {
  const {getDocumentProxy, extractText} = await import('unpdf');
  const doc = await getDocumentProxy(bytes, {isEvalSupported:false, useSystemFonts:false, stopAtErrors:true});
  try {
    if (doc.numPages > 500) throw Error('large');
    const {text} = await extractText(doc);
    const pages = Array.isArray(text) ? text : [text];
    if (pages.some(page => !page.trim())) throw Error('empty');
    return pages.join('\n\n');
  } finally { await doc.cleanup?.(); }
}

if (!isMainThread && parentPort && workerData?.bytes) {
  try {
    const bytes = Buffer.from(workerData.bytes);
    const text = workerData.kind === 'pdf' ? await pdf(new Uint8Array(bytes)) : await office(bytes, workerData.kind);
    if (text.length > maxText) throw Error('large');
    if (!text.trim()) throw Error('empty');
    parentPort.postMessage({text:text.trim()});
  } catch (e) { parentPort.postMessage({error:e.message}); }
}
