import {checkBudget,copyProject,newProject,pruneImages,uid} from './vfx-model.ts';
import type {Frame,Project} from './vfx-model.ts';
export const canvas=(w:number,h:number)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
export async function decode(src:string){const image=new Image();image.src=src;await image.decode();return image;}
type PixelSource=HTMLImageElement|HTMLCanvasElement;
type State={p:Project,fi:number,li:number};
type Edit={before:State,after:State};
export class Session{
 p=newProject('未命名特效',512,512);fi=0;li=0;
 past:Edit[]=[];future:Edit[]=[];
 private pixels=new Map<string,PixelSource>();
 private composites=new Map<string,HTMLCanvasElement>();
 get layer(){return this.p.layers[this.li]}
 get frame(){return this.p.frames[this.fi]}
 get editable(){return this.layer.visible&&!this.layer.locked}
 blank(){return canvas(this.p.width,this.p.height)}
 image(id:string|undefined){return id?this.pixels.get(id):undefined}
 async prepare(p:Project){
  const loaded=new Map<string,PixelSource>();for(const [key,src] of Object.entries(p.images)){
   const same=this.p.images[key]===src&&this.pixels.get(key);loaded.set(key,same||await decode(src));
  }return loaded;
 }
 async replace(p:Project){
  const loaded=await this.prepare(p);this.p=p;this.pixels=loaded;this.composites.clear();
  this.fi=this.li=0;this.past=[];this.future=[];
 }
 store(p:Project,src:string,image:PixelSource){
  const key=uid();p.images[key]=src;this.pixels.set(key,image);return key;
 }
 raster(p:Project,c:HTMLCanvasElement){const copy=canvas(c.width,c.height);copy.getContext('2d')!.drawImage(c,0,0);
  return this.store(p,copy.toDataURL('image/png'),copy);}
 private state():State{return {p:this.p,fi:this.fi,li:this.li}}
 private collect(){
  // Bound undo by retained pixel bytes, including decoded buffers for authoring.
  const seen=new Set(Object.keys(this.p.images));let cost=0;
  for(let i=this.past.length-1;i>=0;i--){for(const [key,url] of Object.entries(this.past[i].before.p.images)){
   if(seen.has(key))continue;seen.add(key);
   const decoded=this.pixels.get(key);
   cost+=url.length*2+(decoded?decoded.width*decoded.height*4:0);
  }if(cost>80*1024*1024||this.past.length-i>40){this.past.splice(0,i+1);break;}}
  const keep=new Set([this.p,...this.past.map(e=>e.before.p),...this.future.map(e=>e.after.p)].flatMap(p=>Object.keys(p.images)));
  for(const k of this.pixels.keys())if(!keep.has(k))this.pixels.delete(k);
 }
 edit(fn:(p:Project)=>void){
  const prev=this.state(),next=copyProject(this.p);
  try{fn(next);pruneImages(next);checkBudget(next);}
  catch(e){this.fi=prev.fi;this.li=prev.li;this.collect();throw e;}
  this.p=next;this.past.push({before:prev,after:this.state()});this.future=[];this.collect();
 }
 undo(redo=false){
  const src=redo?this.future:this.past,dst=redo?this.past:this.future;
  const edit=src.pop();if(!edit)return false;
  // Navigation and playback can move focus without changing the authored document.
  const state=redo?edit.after:edit.before;
  dst.push(edit);this.p=state.p;this.fi=state.fi;this.li=state.li;return true;
 }
 draw(g:CanvasRenderingContext2D,f:Frame,start=0,end=this.p.layers.length){
  for(const l of this.p.layers.slice(start,end)){const img=this.image(f.cels[l.id]);if(!l.visible||!img)continue;g.globalAlpha=l.opacity;g.drawImage(img,0,0);}
  g.globalAlpha=1;
 }
 key(f:Frame){return this.p.width+'x'+this.p.height+':'+JSON.stringify(this.p.layers.filter(l=>l.visible&&f.cels[l.id]).map(l=>[f.cels[l.id],l.opacity]));}
 composite(f:Frame){
  const key=this.key(f);let c=this.composites.get(key);
  if(!c){c=this.blank();this.draw(c.getContext('2d')!,f);this.composites.set(key,c);
   const max=Math.max(2,Math.min(32,Math.floor(32*1024*1024/(4*c.width*c.height))));
   if(this.composites.size>max)this.composites.delete(this.composites.keys().next().value!);}
  return c;
 }
 current(){const c=this.blank(),img=this.image(this.frame.cels[this.layer.id]);if(img)c.getContext('2d')!.drawImage(img,0,0);return c;}
}
