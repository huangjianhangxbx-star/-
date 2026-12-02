'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {zipSync} = require('fflate');
const {PNG} = require('pngjs');
const {readZip} = require('../archive/export-zip.cjs');
const {sha} = require('../workflow/store.cjs');

const LIMITS = {archiveBytes:64*1024*1024, entries:512, imageBytes:32*1024*1024, imagePixels:16*1024*1024, totalPixels:64*1024*1024};
const pngPrefix = 'data:image/png;base64,';
const check=(ok,message)=>{if (!ok) throw Error(message);};
const finite=(n,lo,hi)=>Number.isFinite(n)&&n>=lo&&n<=hi;
const integer=(n,lo,hi)=>Number.isInteger(n)&&finite(n,lo,hi);
const record=x=>x!==null && typeof x==='object'&&!Array.isArray(x);
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)&&!Object.hasOwn(Object.prototype,id);
const validName=name=>typeof name==='string'&&name.trim().length>0&&name.length<=256;
function validateShape(p){
  check(record(p)&&p.schema==='vfx-frame/1','无法识别特效工程版本');
  check(validId(p.id)&&validName(p.name),'工程编号或名称无效');
  check(integer(p.width,1,2048)&&integer(p.height,1,2048),'画布宽高应为 1–2048 像素');
  check(finite(p.ppu,0.000001,10000)&&finite(p.fps,1,60)&&typeof p.loop==='boolean','PPU、FPS 或循环设置无效');
  check(record(p.pivot)&&finite(p.pivot.x,0,p.width)&&finite(p.pivot.y,0,p.height),'挂点超出画布');
  check(Array.isArray(p.layers)&&integer(p.layers.length,1,32)&&Array.isArray(p.frames)&&integer(p.frames.length,1,128),'工程需要 1–32 层和 1–128 帧');
  check(record(p.images)&&Object.keys(p.images).length<=510,'工程图像数量超出 510');
  const imageIds=new Set(Object.keys(p.images));check([...imageIds].every(validId),'图像编号无效');
  const layerIds=new Set(), frameIds=new Set(), cels=new Set();
  for(const l of p.layers){
    check(record(l)&&validId(l.id)&&!layerIds.has(l.id)&&validName(l.name)&&typeof l.visible==='boolean'&&typeof l.locked==='boolean'&&finite(l.opacity,0,1),'图层记录无效或重复');
    layerIds.add(l.id);
  }
  for(const f of p.frames){
    check(record(f)&&validId(f.id)&&!frameIds.has(f.id)&&record(f.cels)&&(f.durationMs===null||finite(f.durationMs,1,60000)),'帧记录或时长无效');
    frameIds.add(f.id);
    for(const [layer,image] of Object.entries(f.cels)){
      check(layerIds.has(layer)&&imageIds.has(image),'帧引用了缺失的图层或像素');cels.add(image);
    }
  }
  if(p.reference!==null){
    const r=p.reference;check(record(r)&&imageIds.has(r.image)&&finite(r.opacity,0,1)&&finite(r.x,-1e6,1e6)&&finite(r.y,-1e6,1e6)&&finite(r.scale,0.000001,1e4),'参考图配置无效');
  }
  check(p.brush===null||(record(p.brush)&&imageIds.has(p.brush.image)),'笔刷原图缺失');
  check(!Object.hasOwn(p,'sources')||(Array.isArray(p.sources)&&p.sources.length<=510&&p.sources.every(id=>imageIds.has(id))),'导入的原图引用无效');
  return cels;
}
function pngDimensions(bytes){
  check(bytes.length>=33&&bytes.length<=LIMITS.imageBytes&&bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'&&bytes.toString('ascii',12,16)==='IHDR','PNG 数据无效或超过 32 MiB');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  check(integer(width,1,4096)&&integer(height,1,4096)&&width*height<=LIMITS.imagePixels,'PNG 尺寸超过 4096 像素');
  return {width,height};
}
function imageBytes(url){
  check(typeof url==='string'&&url.length<=pngPrefix.length+Math.ceil(LIMITS.imageBytes/3)*4&&url.startsWith(pngPrefix),'需要内嵌 PNG 数据');
  const base64=url.slice(pngPrefix.length);
  const bytes=Buffer.from(base64,'base64');
  check(bytes.toString('base64')===base64,'PNG 编码无效');return bytes;
}
function validatePixels(p, getBytes, keepDecoded=false){
  const cels=validateShape(p), cache=new Map(), decoded=new Map();
  let total=0, pixels=0, encodedLength=0;
  for(const id of Object.keys(p.images)){
    const bytes=getBytes(id);
    const {width,height}=pngDimensions(bytes);
    if(cels.has(id)) check(p.width===width&&p.height===height,'绘画层与固定画布尺寸不符');
    const key=sha(bytes);
    total+=bytes.length;pixels+=width*height;encodedLength+=pngPrefix.length+4*Math.ceil(bytes.length/3);
    check(encodedLength<=80*1024*1024,'工程图像编码累计超过 80 MiB');
    check(total<=LIMITS.archiveBytes&&pixels<=LIMITS.totalPixels,'工程像素或字节总量超限（64 Mi 像素 / 64 MiB）');
    if(!cache.has(key)){
      const image=PNG.sync.read(bytes,{checkCRC:true});
      cache.set(key,keepDecoded?image:true);
    }
    if(keepDecoded) decoded.set(id,cache.get(key));
  }
  return decoded;
}
function encodeProject(p){
  const images={},files=Object.create(null);
  validatePixels(p,id=>{
    const bytes=imageBytes(p.images[id]),name='blobs/'+sha(bytes)+'.png';
    images[id]=name;files[name]=bytes;return bytes;
  });
  files['project.json']=Buffer.from(JSON.stringify({...p,images}));
  check(files['project.json'].length<=2*1024*1024,'工程元数据超过 2 MiB');
  check(Object.values(files).reduce((sum,b)=>sum+b.length,0)<=LIMITS.archiveBytes,'工程 ZIP 超过 64 MiB');
  const zip=Buffer.from(zipSync(files,{level:0}));
  check(zip.length<=LIMITS.archiveBytes,'工程 ZIP 超过 64 MiB');return zip;
}
function decodeProject(buffer){
  const {files}=readZip(Buffer.from(buffer),LIMITS);
  check(files['project.json']&&files['project.json'].length<=2*1024*1024,'缺少有效的特效工程清单');
  const p=JSON.parse(files['project.json'].toString('utf8')), used=new Set(['project.json']),images={};
  validatePixels(p,id=>{
    const name=p.images[id];check(typeof name==='string'&&/^blobs\/[a-f0-9]{64}\.png$/.test(name)&&Object.hasOwn(files,name),'工程 PNG 缺失或路径无效');
    const bytes=files[name];
    if(!used.has(name))check(name==='blobs/'+sha(bytes)+'.png','工程 PNG 校验失败');
    images[id]=pngPrefix+bytes.toString('base64');used.add(name);return bytes;
  });
  check(used.size===Object.keys(files).length,'存在未登记的工程文件');
  return {...p,images};
}
async function readBounded(filepath,limit=LIMITS.archiveBytes){
  const h=await fs.open(filepath,'r');
  try{
    const stat=await h.stat();check(stat.isFile()&&stat.size>0&&stat.size<=limit,'文件为空或超过读取上限');
    const data=Buffer.alloc(stat.size);
    let n=0;
    while(n<data.length){
      const {bytesRead}=await h.read(data,n,data.length-n,null);check(bytesRead>0,'文件在读取时发生变化');n+=bytesRead;
    }
    const after=await h.stat();check(after.size===stat.size&&after.mtimeMs===stat.mtimeMs,'文件在读取时发生变化');return data;
  }finally{await h.close();}
}
async function atomicWrite(file,bytes,verify,replace=false){
  const temp=path.join(path.dirname(file),'.vfx-'+randomUUID()+'.tmp');
  try{
    const handle=await fs.open(temp,'wx',0o600);
    try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
    const actual=await readBounded(temp);check(sha(actual)===sha(bytes),'临时文件写入校验失败');
    if(verify)await verify(actual);
    if(replace)await fs.rename(temp,file);
    else await fs.link(temp,file);
  }finally{await fs.unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
module.exports={LIMITS,pngPrefix,check,pngDimensions,imageBytes,validateShape,validatePixels,encodeProject,decodeProject,readBounded,atomicWrite};
