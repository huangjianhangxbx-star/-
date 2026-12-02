export type Layer={id:string,name:string,locked:boolean,visible:boolean,opacity:number};
export type Frame={id:string,sourceName?:string,durationMs:number|null,cels:Record<string,string>};
export type Reference={image:string,x:number,y:number,scale:number,opacity:number};
export interface Project {
 schema:'vfx-frame/1';id:string;name:string;width:number;height:number;ppu:number;fps:number;
 pivot:{x:number,y:number};loop:boolean;layers:Layer[];frames:Frame[];
 images:Record<string,string>;reference:Reference|null;brush:{image:string}|null;sources?:string[];
}
export const uid=()=>crypto.randomUUID();
export const makeLayer=(name:string):Layer=>({id:uid(),name,locked:false,visible:true,opacity:1});
export const makeFrame=():Frame=>({id:uid(),durationMs:null,cels:{}});
export function newProject(name:string,width:number,height:number):Project{
 if (![width,height].every(n=>Number.isInteger(n)&&n>=1&&n<=2048))throw Error('画布宽高须为 1–2048 的整数');
 return {schema:'vfx-frame/1',id:uid(),name:name.trim()||'未命名特效',width,height,ppu:100,fps:12,
 pivot:{x:width/2,y:height/2},loop:true,layers:[makeLayer('主笔触')],frames:[makeFrame()],
 images:{},reference:null,brush:null};
}
export function duplicateRange(p:Project,start:number,end:number,onlyLayer?:string){
 const copies=p.frames.slice(start,end+1).map(f=>({...f,id:uid(),cels:onlyLayer?
 (f.cels[onlyLayer]?{[onlyLayer]:f.cels[onlyLayer]}:{}):{...f.cels}}));
 if(copies.length+p.frames.length>128)throw Error('每个工程最多 128 帧');
 p.frames.splice(end+1,0,...copies);
}
export const frameLength=(p:Project,i:number)=>p.frames[i].durationMs??1000/p.fps;
export function frameAt(p:Project,time:number){
 let end=0;for(let i=0;i<p.frames.length;i++){end+=frameLength(p,i);if(time<end)return i;}return p.frames.length-1;
}
export function pruneImages(p:Project){
 const live=new Set(p.frames.flatMap(f=>Object.values(f.cels)));
 for(const key of p.sources??[])live.add(key);
 if(p.reference)live.add(p.reference.image);if(p.brush)live.add(p.brush.image);
 for(const key of Object.keys(p.images))if(!live.has(key))delete p.images[key];
}
// Pixel payloads are immutable strings. Copy the editable mappings, sharing their backing data.
export function copyProject(p:Project):Project{
 return {...p,pivot:{...p.pivot},layers:p.layers.map(l=>({...l})),frames:p.frames.map(f=>({...f,cels:{...f.cels}})),
 reference:p.reference&&{...p.reference},brush:p.brush&&{...p.brush},sources:[...(p.sources??[])],images:{...p.images}};
}
export function checkBudget(p:Project){
 const ids=Object.keys(p.images);
 if(p.layers.length>32||p.frames.length>128||ids.length>510)throw Error('工程超过 32 层、128 帧或 510 张独立图像的上限');
 let pixels=0,bytes=0;
 for(const data of Object.values(p.images)){
  const header=atob(data.slice(data.indexOf(',')+1,data.indexOf(',')+33));
  const d=new DataView(Uint8Array.from(header,ch=>ch.charCodeAt(0)).buffer);
  pixels+=d.getUint32(16)*d.getUint32(20);bytes+=data.length;
 }
 if(pixels>64*1024*1024||bytes>80*1024*1024)throw Error('超出工程像素或文件预算，请减少画布尺寸或帧数');
}
