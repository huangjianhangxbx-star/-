import assert from 'node:assert/strict';
import test from 'node:test';
import {Session} from '../desktop/vfx-session.ts';
import {makeFrame, makeLayer} from '../desktop/vfx-model.ts';

test('redo restores the edited frame and layer even when navigation happened before undo',()=>{
 const s=new Session();
 s.edit(p=>{p.layers.push(makeLayer('亮刃'));p.frames.push(makeFrame());});
 s.fi=1;s.li=1;
 const frame=s.frame.id, layer=s.layer.id;
 s.edit(p=>{p.frames[s.fi].durationMs=141;});
 s.fi=0;s.li=0;
 assert.ok(s.undo());assert.equal(s.frame.id,frame);assert.equal(s.layer.id,layer);
 assert.equal(s.frame.durationMs,null);
 s.fi=0;s.li=0;
 assert.ok(s.undo(true));assert.equal(s.frame.id,frame);assert.equal(s.layer.id,layer);
 assert.equal(s.frame.durationMs,141);
 s.fi=0;s.li=0;assert.ok(s.undo());assert.equal(s.frame.id,frame);assert.equal(s.layer.id,layer);
});

test('structural edits restore distinct before/after selections across repeated undo and redo',()=>{
 const s=new Session(), first=s.frame.id;
 s.edit(p=>{p.frames.push(makeFrame());s.fi=1;});
 const added=s.frame.id;
 s.fi=0;
 s.undo();assert.equal(s.frame.id,first);assert.equal(s.p.frames.length,1);
 s.undo(true);assert.equal(s.frame.id,added);assert.equal(s.p.frames.length,2);
 s.edit(p=>{p.frames.splice(s.fi,1);s.fi=0;});
 s.undo();assert.equal(s.frame.id,added);
 s.undo(true);assert.equal(s.frame.id,first);
});

test('bounded undo keeps 40 edits and a new branch discards redo',()=>{
 const s=new Session();
 for(let n=1;n<=47;n++)s.edit(p=>{p.frames[0].durationMs=n;});
 let undone=0;while(s.undo())undone++;
 assert.equal(undone,40);assert.equal(s.frame.durationMs,7);
 s.edit(p=>{p.frames[0].durationMs=15;});assert.equal(s.undo(true),false);
});
test('history accounts for original reference pixel dimensions even with a small drawing canvas',()=>{
 const s=new Session();
 const header=Buffer.alloc(24);header.writeUInt32BE(4096,16);header.writeUInt32BE(4096,20);
 const png='data:image/png;base64,'+header.toString('base64');
 // These stubs stand for decoded 64 MiB images; allocating three real copies is unnecessary.
 const image={width:4096,height:4096} as HTMLCanvasElement;
 for(let i=0;i<4;i++)s.edit(p=>{p.brush={image:s.store(p,png,image)};});
 assert.equal(s.past.length,1);
});
