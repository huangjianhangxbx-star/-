import test from 'node:test';
import assert from 'node:assert/strict';
import {newProject,makeFrame} from '../desktop/vfx-model.ts';
import {sequenceLayout,orderFiles} from '../desktop/vfx-sequence-import.ts';
test('blank project adopts source dimensions; occupied artwork keeps dimensions',()=>{
 const p=newProject('test',512,512);
 assert.deepEqual(sequenceLayout(p,1152,289,5),{replaceBlank:true,width:1152,height:289});
 p.frames.push(makeFrame());
 assert.throws(()=>sequenceLayout(p,1152,289,5),/新建/);
 assert.deepEqual(sequenceLayout(p,512,512,5),{replaceBlank:false,width:512,height:512});
});
test('frame order is natural and independent of Explorer selection order',()=>{
 const files=['ATK-10.png','ATK-2.png','ATK-1.png'].map(name=>({name}));
 assert.deepEqual(orderFiles(files).map(f=>f.name),['ATK-1.png','ATK-2.png','ATK-10.png']);
 assert.equal(files[0].name,'ATK-10.png');
});
test('preflight checks frame and pixel budgets before decoding a batch',()=>{
 const p=newProject('test',512,512);
 assert.throws(()=>sequenceLayout(p,512,512,129),/128/);
 assert.throws(()=>sequenceLayout(p,2048,2048,17),/像素/);
});
