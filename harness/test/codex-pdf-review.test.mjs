import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deflateSync} from 'node:zlib';
import {inlinableText} from '../agent/pi-engine.mjs';
function pdf(content){
 const contents=Array.isArray(content)?content:[content];
 const streams=contents.map(c=>deflateSync(Buffer.from(c,'latin1')));
 const fontId=4+streams.length;
 const refs=streams.map((_,i)=>`${4+i} 0 R`).join(' ');
 const objs=[
  Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
  Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
  Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents [${refs}] >>`),
  ...streams.map(stream=>Buffer.concat([Buffer.from(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),stream,Buffer.from('\nendstream')])),
  Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')];
 let out=Buffer.from('%PDF-1.4\n');const offsets=[0];
 for(let i=0;i<objs.length;i++){offsets.push(out.length);out=Buffer.concat([out,Buffer.from(`${i+1} 0 obj\n`),objs[i],Buffer.from('\nendobj\n')]);}
 const xref=out.length;
 return Buffer.concat([out,Buffer.from(`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)]);
}
const item=bytes=>({id:'pdf-fixture',name:'fixture.pdf',mime:'application/pdf',bytesBase64:bytes.toString('base64')});
test('digital PDF cannot silently lose hexadecimal text while accepting its literal header',()=>{
 const bytes=pdf('BT /F1 12 Tf 72 720 Td (HEADER) Tj 0 -20 Td <494D504F5254414E545F424F4459> Tj ET');
 const result=inlinableText(item(bytes));
 assert.ok(result===null || result.text.includes('IMPORTANT_BODY'),'unsupported text must be refused or carried; HEADER alone is silent partial extraction');
});
test('PDF text expansion must have an aggregate limit, not only a per-stream bound',()=>{
 const result=inlinableText(item(pdf(Array.from({length:2},()=>`BT /F1 12 Tf 72 720 Td (${'A'.repeat(5*1024*1024)}) Tj ET`))));
 assert.ok(result===null || Buffer.byteLength(result.text)<=8*1024*1024,'multiple individually bounded streams can exceed 8MB in aggregate; refuse or explicitly bound the whole extraction');
});
