'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {PNG}=require('pngjs');
const {check,validateShape,validatePixels,imageBytes,LIMITS}=require('./vfx-store.cjs');
const json=value=>JSON.stringify(value,null,2)+'\n';
const isWhole=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;

function exportLayout(p, options){
  const {columns=Math.ceil(Math.sqrt(p.frames.length)),padding=0,prefix='slash'}=options||{};
  check(typeof prefix==='string'&&/^[\p{L}\p{N}_-]{1,60}$/u.test(prefix)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(prefix),'导出名称请用 1–60 个字母、汉字、数字、下划线或短横线');
  check(isWhole(columns,1,128)&&isWhole(padding,0,64),'图集列数应为 1–128，留边应为 0–64 像素');
  const rows=Math.ceil(p.frames.length/columns), cellWidth=p.width+2*padding,cellHeight=p.height+2*padding,width=cellWidth*columns,height=cellHeight*rows;
  check(width<=16384&&height<=16384&&width*height<=LIMITS.totalPixels,'图集超过 16384 边长或 64 Mi 像素，请调整列数或减少帧数');
  return {prefix,rows,columns,padding,cellWidth,cellHeight,width,height};
}
function composeFrame(p,f,images){
  const out=new PNG({width:p.width,height:p.height});
  for(const layer of p.layers){
    const cel=f.cels[layer.id];
    if(!layer.visible||!layer.opacity||!cel)continue;
    const source=images.get(cel).data, dest=out.data;
    for(let i=0;i<dest.length;i+=4){
      const a=source[i+3]/255*layer.opacity;
      if(a===0)continue;
      const retained=dest[i+3]/255*(1-a), alpha=a+retained;
      for(let ch=0;ch<3;ch++)dest[i+ch]=Math.round((source[i+ch]*a+dest[i+ch]*retained)/alpha);
      dest[i+3]=Math.round(alpha*255);
    }
  }
  return out;
}
async function exportFrames(parent, p,options){
  validateShape(p);
  const atlas=exportLayout(p,options);
  const images=validatePixels(p,id=>imageBytes(p.images[id]),true);
  const stage=await fs.mkdtemp(path.join(parent,'.vfx-export-'));
  const target=path.join(parent,atlas.prefix),published=[];
  let reserved=false;
  try{
    const sheet=new PNG({width:atlas.width,height:atlas.height});
    const frames=[];
    for(const [index,frame] of p.frames.entries()){
      const sprite=composeFrame(p,frame,images),x=index%atlas.columns*atlas.cellWidth+atlas.padding,y=Math.floor(index/atlas.columns)*atlas.cellHeight+atlas.padding;
      PNG.bitblt(sprite,sheet,0,0,p.width,p.height,x,y);
      const file=atlas.prefix+'_'+String(index+1).padStart(4,'0')+'.png';
      await fs.writeFile(path.join(stage,file),PNG.sync.write(sprite));
      frames.push({id:frame.id,index,file,durationMs:frame.durationMs??1000/p.fps,
        rect:{x,y,width:p.width,height:p.height},unityRect:{x,y:atlas.height-y-p.height,width:p.width,height:p.height}});
    }
    const atlasName=atlas.prefix+'_atlas.png';
    await fs.writeFile(path.join(stage,atlasName),PNG.sync.write(sheet));
    const manifest={schema:'vfx-sequence/1',projectId:p.id,name:p.name,width:p.width,height:p.height,ppu:p.ppu,defaultFps:p.fps,loop:p.loop,
      coordinates:'pixel-edge/top-left/x-right/y-down',durationUnit:'ms',alpha:'straight',colorSpace:'sRGB',
      pivot:p.pivot,unityPivot:{x:p.pivot.x/p.width,y:1-p.pivot.y/p.height},frameCount:frames.length,
      atlas:{file:atlasName,width:atlas.width,height:atlas.height,columns:atlas.columns,rows:atlas.rows,padding:atlas.padding},frames};
    await fs.writeFile(path.join(stage,'manifest.json'),json(manifest));
    // Reserve destination exclusively, then publish completed files without replacing existing files.
    try{await fs.mkdir(target);reserved=true;}catch(error){if(error.code==='EEXIST')throw Error('同名导出目录已存在，请更改前缀或选择其他目录');throw error;}
    for(const file of [...frames.map(f=>f.file),atlasName,'manifest.json']){
      const dest=path.join(target,file);await fs.link(path.join(stage,file),dest);published.push(dest);
    }
    return target;
  }catch(error){
    for(const dest of published)await fs.unlink(dest).catch(()=>{});
    if(reserved)await fs.rmdir(target).catch(()=>{});
    throw error;
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}
module.exports={exportLayout,composeFrame,exportFrames};
