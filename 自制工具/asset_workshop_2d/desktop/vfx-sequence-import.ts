import type {Project} from './vfx-model.ts';
import {decode} from './vfx-session.ts';

const order=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
export function orderFiles<T extends {name:string}>(files:readonly T[]):T[]{
 return [...files].sort((a,b)=>order.compare(a.name,b.name));
}

export function sequenceLayout(p:Project,width:number,height:number,count:number){
 if(![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=2048))throw Error('逐帧 PNG 的宽高须在 1–2048 像素内');
 const replaceBlank=p.frames.length===1&&p.frames[0].durationMs===null&&!Object.keys(p.frames[0].cels).length;
 if(!count||p.frames.length+count-Number(replaceBlank)>128)throw Error('导入后最多 128 帧');
 const canResize=replaceBlank&&!p.reference&&!p.sources?.length;
 if(!canResize&&(width!==p.width||height!==p.height))
  throw Error('图片为 '+width+' × '+height+'，当前工程为 '+p.width+' × '+p.height+'。请在空白新建工程中拖入，或先统一图片尺寸。');
 if(count*width*height>64*1024*1024)throw Error('这批序列超过工程像素预算');
 return {replaceBlank,width,height};
}

function readUrl(file:File):Promise<string>{
 return new Promise((resolve,reject)=>{
  const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(Error('读取失败：'+file.name));r.readAsDataURL(new Blob([file],{type:'image/png'}));
 });
}
export async function readSequence(files:File[],p:Project){
 if(!files.length||files.length>128)throw Error('每次可导入 1–128 张 PNG');
 const sorted=orderFiles(files);
 const retained=Object.values(p.images);
 if(sorted.length+retained.length>510)throw Error('导入后工程图像数将超过 510 张');
 const sizeBudget=retained.reduce((sum,src)=>sum+src.length,0)+sorted.reduce((sum,f)=>sum+22+4*Math.ceil(f.size/3),0);
 if(sizeBudget>80*1024*1024)throw Error('这批图片与当前工程合计超过 80 MiB 编码预算');
 let width=0,height=0;
 for(const file of sorted){
  if(file.size>32*1024*1024)throw Error(file.name+' 超过 32 MiB');
  const header=new DataView(await file.slice(0,24).arrayBuffer());
  if(header.byteLength!==24||header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a||header.getUint32(12)!==0x49484452)
   throw Error(file.name+' 不是有效的 PNG，整批未导入');
  const w=header.getUint32(16),h=header.getUint32(20);
  if(!width){width=w;height=h;}
  if(w!==width||h!==height)throw Error(file.name+' 是 '+w+' × '+h+'，同一序列的 PNG 须统一为 '+width+' × '+height);
 }
 const layout=sequenceLayout(p,width,height,sorted.length);
 let pixels=width*height*sorted.length;
 for(const url of retained){
  const header=atob(url.slice(url.indexOf(',')+1,url.indexOf(',')+33));
  const view=new DataView(Uint8Array.from(header,ch=>ch.charCodeAt(0)).buffer);
  pixels+=view.getUint32(16)*view.getUint32(20);
 }
 if(pixels>64*1024*1024)throw Error('这批图片与当前工程合计超过 64 Mi 像素');
 const images=[];
 for(const file of sorted){
  const url=await readUrl(file);
  try{const image=await decode(url);images.push({name:file.name,url,image});}
  catch{throw Error('无法解码 '+file.name+'，整批未导入');}
 }
 return {layout,images};
}
