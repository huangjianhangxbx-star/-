import test from 'node:test';
import assert from 'node:assert/strict';
import {newProject,frameAt,frameLength,duplicateRange,pruneImages} from '../desktop/vfx-model.ts';
test('frame copies retain original cel identities and have independent mappings',()=>{
 const p=newProject('Test',256,384);const f=p.frames[0];f.cels[p.layers[0].id]='ink';duplicateRange(p,0,0);assert.notEqual(p.frames[1].id,f.id);p.frames[1].cels[p.layers[0].id]='other';assert.equal(f.cels[p.layers[0].id],'ink');
});
test('duration overrides survive FPS change and exact boundaries advance',()=>{
 const p=newProject('Time',64,64);duplicateRange(p,0,0);p.fps=20;p.frames[0].durationMs=100;assert.equal(frameLength(p,1),50);assert.equal(frameAt(p,99),0);assert.equal(frameAt(p,100),1);assert.equal(frameAt(p,149),1);
});
test('prune retains imported source and brush references',()=>{
 const p=newProject('Test',64,64);p.images={source:'a',brush:'b',discard:'c'};p.sources=['source'];p.brush={image:'brush'};pruneImages(p);assert.deepEqual(Object.keys(p.images).sort(),['brush','source']);
});
