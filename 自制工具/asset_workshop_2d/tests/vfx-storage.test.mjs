import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {PNG}=require('pngjs');
const {zipSync,unzipSync}=require('fflate');
const {encodeProject,decodeProject,atomicWrite}=require('../desktop/vfx-store.cjs');
const {exportFrames}=require('../desktop/vfx-export.cjs');
const {createVfxSession}=require('../desktop/vfx-session.cjs');

function painted(r,g,b,a) {
  const png=new PNG({width:2,height:2});
  for(let i=0;i<16;i+=4) png.data.set([r,g,b,a],i);
  return 'data:image/png;base64,'+PNG.sync.write(png).toString('base64');
}
function project() {
  return {schema:'vfx-frame/1',id:'p',name:'原创测试',width:2,height:2,ppu:100,fps:10,loop:true,pivot:{x:0.5,y:1.5},
    layers:[{id:'red',name:'底色',visible:true,locked:false,opacity:1},{id:'blue',name:'半透',visible:true,locked:true,opacity:0.5},{id:'hidden',name:'隐藏',visible:false,locked:false,opacity:1}],
    frames:[{id:'a',durationMs:null,cels:{red:'r',blue:'b',hidden:'o'}},{id:'b',durationMs:175,cels:{blue:'b'}},{id:'c',durationMs:null,cels:{}}],
    images:{r:painted(255,0,0,255),b:painted(0,0,255,255),o:painted(0,255,0,255)},
    reference:{image:'o',x:1,y:2,scale:0.3,opacity:0.4},brush:{image:'b'},sources:['o']};
}
async function scratch(t) {
  const parent=path.resolve('validation/vfx-frame');await fs.mkdir(parent,{recursive:true});
  const dir=await fs.mkdtemp(path.join(parent,'storage-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;
}
test('archive roundtrip with original imported PNGs, schema, integrity and path checks',()=>{
  const p=project();assert.deepEqual(decodeProject(encodeProject(p)),p);
  const files=unzipSync(encodeProject(p));const key=Object.keys(files).find(x=>x.endsWith('.png'));
  files[key]=Buffer.from([1,2,3]);assert.throws(()=>decodeProject(Buffer.from(zipSync(files))));
  assert.throws(()=>decodeProject(Buffer.from(zipSync({'../outside':Buffer.alloc(4)}))));
  for(const mutate of [q=>q.frames[0].cels.red='absent',q=>q.fps=0,q=>q.layers.push(q.layers[0]),q=>q.width=4096,q=>q.width=3,q=>q.reference.image='xxx',q=>q.sources=['absent']]){
    const q=project(); mutate(q);assert.throws(()=>encodeProject(q));
  }
});
test('export reloads matching straight-alpha sprites and padded atlas with fixed pivot and uneven durations',async t=>{
  const dir=await scratch(t),p=project(),options={prefix:'slash',padding:1,columns:2};
  const out=await exportFrames(dir,p,options),m=JSON.parse(await fs.readFile(path.join(out,'manifest.json')));
  const atlas=PNG.sync.read(await fs.readFile(path.join(out,m.atlas.file)));
  assert.equal(atlas.width,8);assert.equal(atlas.height,8);
  assert.deepEqual(m.unityPivot,{x:0.25,y:0.25});assert.deepEqual(m.frames.map(f=>f.durationMs),[100,175,100]);
  for(const [i,f] of m.frames.entries()){
    const p=PNG.sync.read(await fs.readFile(path.join(out,f.file)));
    assert.equal(f.file,'slash_000'+(i+1)+'.png');
    for(let y=0;y<p.height;y++)for(let x=0;x<p.width;x++){
      const offset=((f.rect.y+y)*atlas.width+f.rect.x+x)*4,at=(y*p.width+x)*4;
      assert.deepEqual(atlas.data.subarray(offset,offset+4),p.data.subarray(at,at+4));
    }
    const rgba=[...p.data.subarray(0,4)];
    if(i===0) assert.deepEqual(rgba,[128,0,128,255]);
    if(i===1) assert.deepEqual(rgba,[0,0,255,128]);
    if(i===2) assert.deepEqual(rgba,[0,0,0,0]);
  }
  assert.equal(atlas.data[3],0);assert.equal(atlas.data[(7*8+7)*4+3],0);
  await assert.rejects(exportFrames(dir,p,options));await assert.rejects(exportFrames(dir,p,{...options,prefix:'../unsafe'}));
});
test('recovery and open failure protect prior bytes, canceled save-as keeps target, stale checkpoint ignored',async t=>{
  const dir=await scratch(t),file=path.join(dir,'draw.zip'),bad=path.join(dir,'bad.zip'),drafts=path.join(dir,'profile');
  let pickedSave=file,pickedOpen=null;
  const deps={directory:drafts,pickSave:async()=>pickedSave,pickOpen:async()=>pickedOpen,confirmReplace:async()=>true};
  const s=await createVfxSession(deps);const p=project();s.changed(1);await s.save(p,false,1);
  const before=await fs.readFile(file);assert.equal(s.status().dirty,false);
  const q={...p,name:'新的笔触'};s.changed(2);await s.checkpoint(q,2);await s.checkpoint(p,1);
  let reopened=await createVfxSession(deps);assert.deepEqual(await reopened.restore(),q);assert.equal(reopened.status().dirty,true);
  pickedSave=null;assert.equal(await s.save(q,true,2),null);assert.equal(s.status().path,file);
  await fs.writeFile(bad,'damaged');pickedOpen=bad;await assert.rejects(s.open());assert.deepEqual(await s.restore(),q);
  await s.discard();reopened=await createVfxSession(deps);assert.deepEqual(await reopened.restore(),p);
  assert.deepEqual(await fs.readFile(file),before);
  await assert.rejects(atomicWrite(file,Buffer.from('invalid'),()=>{throw Error('failed');},true));assert.deepEqual(await fs.readFile(file),before);
  await fs.writeFile(file,'externally edited');await assert.rejects(s.save(q,false,2));assert.equal(await fs.readFile(file,'utf8'),'externally edited');
  await s.reset();assert.equal(await s.restore(),null);
});
