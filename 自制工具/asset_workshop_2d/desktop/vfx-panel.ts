import {readSequence} from './vfx-sequence-import.ts';
import {Session,canvas,decode} from './vfx-session.ts';
import {duplicateRange,frameAt,frameLength,makeFrame,makeLayer,newProject,uid} from './vfx-model.ts';
import type {Project} from './vfx-model.ts';
import {mountPaint} from './vfx-paint.ts';
import {mountAssist} from './vfx-assist.ts';

interface Files{
 restore():Promise<Project|null>;status():Promise<{dirty:boolean,path:string|null}>;
 open():Promise<Project|null>;save(p:Project,saveAs:boolean,revision:number):Promise<string|null>;
 reset():Promise<void>;checkpoint(p:Project,revision:number):Promise<void>;changed(revision:number):Promise<void>;
 importPng():Promise<{name:string,dataUrl:string,width:number,height:number}|null>;
 export(p:Project,opts:{columns:number,padding:number,prefix:string}):Promise<string|null>;
 decide():Promise<'save'|'discard'|'cancel'>;onClose(f:()=>void):void;close():Promise<void>;
}
const files=(window as unknown as {vfxFiles:Files}).vfxFiles;
const get=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id)! as T;
const el=(id:string)=>get('vf-'+id),input=(id:string)=>get<HTMLInputElement>('vf-'+id);
const val=(id:string)=>Number(input(id).value);
if(files){
const root=get('vfx-workspace'),s=new Session();
let active=false,initialized=false,busy=false,dirty=false,revision=0,anchor=0,play=false,raf=0;
let autosave:ReturnType<typeof setTimeout>|undefined;
const range=()=>[Math.min(anchor,s.fi),Math.max(anchor,s.fi)] as const;
const say=(text:string,error=false)=>{el('status').textContent=text;el('status').dataset.error=String(error);};
const fail=(e:unknown)=>say(e && typeof e==='object' && 'message' in e?String(e.message):String(e),true);
function pause(){play=false;cancelAnimationFrame(raf);el('play').textContent='播放';}
function dirtyUI(){
 el('doc').textContent=s.p.name+'　'+s.p.width+' × '+s.p.height+' px　'+(dirty?'● 待保存':'');
 (el('undo') as HTMLButtonElement).disabled=!s.past.length;(el('redo') as HTMLButtonElement).disabled=!s.future.length;
}
function mark(){
 revision++;dirty=true;dirtyUI();void files.changed(revision).catch(fail);clearTimeout(autosave);
 const r=revision,p=s.p;autosave=setTimeout(()=>{void files.checkpoint(p,r).catch(fail)},900);
}
function edit(fn:(p:Project)=>void){
 if(busy)return;pause();try{s.edit(fn);anchor=s.fi;mark();render();}catch(e){fail(e);}
}
function num(id:string,min:number,max:number){const n=val(id);if(!input(id).value||!Number.isFinite(n)||n<min||n>max)throw Error('请输入 '+min+' 至 '+max+' 之间的值');return n;}
function paintBase(){
 const c=s.blank(),g=c.getContext('2d')!;

 const bg=input('bg').value;if(bg){g.fillStyle=bg;g.fillRect(0,0,c.width,c.height);}
 const r=s.p.reference,img=s.image(r?.image);
 if(r&&img){g.save();g.translate(r.x,r.y);g.scale(r.scale,r.scale);g.globalAlpha=r.opacity;g.drawImage(img,0,0);g.restore();}
 if(input('onion').checked&&!play){
  for(const [dir,prefix] of [[-1,'prev'],[1,'next']] as const){
   const n=Math.min(3,val(prefix+'-count'));for(let d=n;d>=1;d--){const f=s.p.frames[s.fi+dir*d];if(!f)continue;
    const img=input('onion-layer').checked?s.image(f.cels[s.layer.id]):s.composite(f);if(!img)continue;
    const tint=s.blank(),t=tint.getContext('2d')!;t.drawImage(img,0,0);t.globalCompositeOperation='source-in';t.fillStyle=input(prefix+'-color').value;t.fillRect(0,0,c.width,c.height);
    g.globalAlpha=val('onion-alpha')/d;g.drawImage(tint,0,0);
   }
  }g.globalAlpha=1;
 }
 s.draw(g,s.frame,0,s.li);return c;
}
const paint=mountPaint(el('paint'),{
 size:()=>({width:s.p.width,height:s.p.height}),current:()=>s.current(),background:paintBase,
 foreground:()=>{const c=s.blank();s.draw(c.getContext('2d')!,s.frame,s.li+1);return c;},
 opacity:()=>s.layer.visible?s.layer.opacity:0,editable:()=>s.editable&&!busy,
 beforeEdit:pause,message:say,pivot:()=>s.p.pivot,
 setPivot:(x,y)=>edit(p=>{p.pivot={x,y}}),commit:c=>edit(p=>{p.frames[s.fi].cels[s.layer.id]=s.raster(p,c);}),
 brush:()=>s.image(s.p.brush?.image) as HTMLImageElement|null,
 setBrush:src=>{void locked(async()=>{const img=await decode(src);applyAsyncEdit(p=>{p.brush={image:s.store(p,src,img)};});});},
 importLayer:(c,src)=>{void locked(async()=>{const img=await decode(src);applyAsyncEdit(p=>{
  const l=makeLayer('导入图层');p.layers.push(l);s.li=p.layers.length-1;
  p.frames[s.fi].cels[l.id]=s.raster(p,c);(p.sources??=[]).push(s.store(p,src,img));
 });});}
});
const assist=mountAssist(el('assist'),{
 source:()=>{pause();return s.current();},label:()=>s.p.name+' · 第 '+(s.fi+1)+' 帧 · '+s.layer.name,
 editable:()=>s.editable&&!busy,maxFrames:()=>128-s.p.frames.length,message:say,
 commit:cs=>applyAsyncEdit(p=>{const f=p.frames[s.fi];const seq=cs.map(c=>({...f,id:uid(),cels:{...f.cels,[s.layer.id]:s.raster(p,c)}}));
 p.frames.splice(s.fi+1,0,...seq);s.fi++;})
});
function applyAsyncEdit(fn:(p:Project)=>void){s.edit(fn);anchor=s.fi;mark();render();}
async function locked(task:()=>Promise<void>){
 if(busy)return;busy=true;pause();root.inert=true;
 try{await task();}catch(e){fail(e);}finally{busy=false;root.inert=false;if(active){paint.refresh();assist.refresh();}}
}
async function importSequence(files:File[]){
 if(!active||!files.length)return;
 let imported=false;
 await locked(async()=>{
  paint.cancel();
  assist.cancel();
  say('正在读取 '+files.length+' 张逐帧 PNG…');
  const {images,layout}=await readSequence(files,s.p);
  applyAsyncEdit(p=>{
   if(p.width!==layout.width||p.height!==layout.height){
    p.pivot={x:p.pivot.x*layout.width/p.width,y:p.pivot.y*layout.height/p.height};
    p.width=layout.width;p.height=layout.height;
   }
   let layer=p.layers[s.li];
   if(layer.locked||!layer.visible||layer.opacity!==1){
    layer=makeLayer('导入序列');p.layers.push(layer);s.li=p.layers.length-1;
   }
   const frames=images.map(({url,image,name})=>({
    ...makeFrame(),sourceName:name,cels:{[layer.id]:s.store(p,url,image)}
   }));
   const start=layout.replaceBlank?0:s.fi+1;
   p.frames.splice(start,layout.replaceBlank?1:0,...frames);s.fi=start;
  });
  imported=true;
  say('已导入 '+images.length+' 帧 · '+images[0].name+(images.length>1?' → '+images[images.length-1].name:'')+' · '+layout.width+' × '+layout.height+' px');
 });
 if(imported&&active&&files.length>1)el('play').click();
}
const chooser=input('sequence-files');
on('import-sequence',()=>chooser.click());
chooser.onchange=()=>{const batch=Array.from(chooser.files??[]);chooser.value='';void importSequence(batch);};
function fileDrag(e:DragEvent){return active&&e.dataTransfer?.types.includes('Files');}
function dropReady(){return !busy&&!document.querySelector('dialog[open]');}
window.addEventListener('dragover',e=>{
 if(!fileDrag(e))return;
 e.preventDefault();const ready=dropReady();e.dataTransfer!.dropEffect=ready?'copy':'none';
 root.classList.toggle('vf-drop-ready',ready);
});
window.addEventListener('dragleave',e=>{
 if(!e.relatedTarget)root.classList.remove('vf-drop-ready');
});
window.addEventListener('drop',e=>{
 if(!fileDrag(e))return;
 e.preventDefault();root.classList.remove('vf-drop-ready');
 if(dropReady())void importSequence(Array.from(e.dataTransfer!.files));
},true);
function moveFrame(index:number,extend=false){
 pause();paint.cancel();assist.cancel();s.fi=Math.max(0,Math.min(index,s.p.frames.length-1));if(!extend)anchor=s.fi;render();
}
const thumbs=new Map<string,{key:string,button:HTMLButtonElement}>();
function timeline(){
 const track=el('frames'),keep=new Set(s.p.frames.map(f=>f.id));
 for(const [id,{button}] of thumbs)if(!keep.has(id)){button.remove();thumbs.delete(id);}
 let before=track.firstElementChild;const [a,b]=range();
 s.p.frames.forEach((f,i)=>{
  let item=thumbs.get(f.id);if(!item){
   const button=document.createElement('button');button.type='button';button.draggable=true;button.dataset.frame=f.id;
   button.append(canvas(48,38),document.createElement('span'));item={key:'!',button};thumbs.set(f.id,item);
   button.onclick=e=>moveFrame(s.p.frames.findIndex(x=>x.id===f.id),e.shiftKey);
   button.ondragstart=e=>e.dataTransfer?.setData('text/plain',f.id);button.ondragover=e=>e.preventDefault();
   button.ondrop=e=>{e.preventDefault();const from=s.p.frames.findIndex(x=>x.id===e.dataTransfer?.getData('text/plain')),to=s.p.frames.findIndex(x=>x.id===f.id);if(from<0||from===to)return;edit(p=>{p.frames.splice(to,0,p.frames.splice(from,1)[0]);s.fi=to;});};
  }
  const {button}=item,key=s.key(f);if(key!==item.key){item.key=key;const c=button.firstElementChild as HTMLCanvasElement,g=c.getContext('2d')!,z=Math.min(c.width/s.p.width,c.height/s.p.height);
   g.clearRect(0,0,c.width,c.height);g.drawImage(s.composite(f),(c.width-s.p.width*z)/2,(c.height-s.p.height*z)/2,s.p.width*z,s.p.height*z);}
  button.lastElementChild!.textContent=String(i+1).padStart(2,'0');button.title=(f.sourceName?f.sourceName+' · ':'')+'第 '+(i+1)+' 帧 · '+Math.round(frameLength(s.p,i))+' ms';
  button.setAttribute('aria-current',String(i===s.fi));button.setAttribute('aria-selected',String(i>=a&&i<=b));
  if(button!==before)track.insertBefore(button,before);before=button.nextElementSibling;
 });
}
const startTime=(i:number)=>s.p.frames.slice(0,i).reduce((sum,_,j)=>sum+frameLength(s.p,j),0);
function updateTime(){el('position').textContent=(s.fi+1)+' / '+s.p.frames.length;input('scrub').max=String(Math.max(0,Math.ceil(startTime(s.p.frames.length))-1));input('scrub').value=String(startTime(s.fi));}
function render(){
 if(!active)return;dirtyUI();timeline();updateTime();
 const list=el('layers');list.replaceChildren();s.p.layers.forEach((l,i)=>{const b=document.createElement('button');b.textContent=l.name+(l.locked?' · 锁定':'')+(!l.visible?' · 隐藏':'');b.setAttribute('aria-pressed',String(i===s.li));b.onclick=()=>{pause();paint.cancel();assist.cancel();s.li=i;render();};list.prepend(b);});
 input('layer-name').value=s.layer.name;input('visible').checked=s.layer.visible;input('locked').checked=s.layer.locked;input('alpha').value=String(s.layer.opacity);
 input('fps').value=String(s.p.fps);input('ppu').value=String(s.p.ppu);input('loop').checked=s.p.loop;
 input('duration').value=s.frame.durationMs===null?'':String(s.frame.durationMs);
 input('pivot-x').value=String(s.p.pivot.x);input('pivot-y').value=String(s.p.pivot.y);
 for(const [field,prop] of [['x','x'],['y','y'],['alpha','opacity'],['scale','scale']] as const){
  const ctl=input('ref-'+field);ctl.disabled=!s.p.reference;ctl.value=String(s.p.reference?.[prop]??0);
 }
 paint.refresh();assist.refresh();
}
function on(id:string,fn:()=>void){el(id).onclick=fn;}
function change(id:string,fn:()=>void){input(id).onchange=fn;}
on('add-layer',()=>edit(p=>{p.layers.push(makeLayer('图层 '+(p.layers.length+1)));s.li=p.layers.length-1;}));
on('copy-layer',()=>edit(p=>{const source=s.layer,id=uid();p.layers.splice(s.li+1,0,{...source,id,name:source.name+' 副本'});for(const f of p.frames){if(f.cels[source.id])f.cels[id]=f.cels[source.id];}s.li++;}));
on('del-layer',()=>edit(p=>{if(p.layers.length===1||s.layer.locked)throw Error('请保留一个绘画层，删除前请解锁');for(const f of p.frames)delete f.cels[s.layer.id];p.layers.splice(s.li,1);s.li=Math.min(s.li,p.layers.length-1);}));
for(const [id,offset] of [['layer-up',1],['layer-down',-1]] as const)on(id,()=>{const to=s.li+offset;if(to<0||to>=s.p.layers.length)return;edit(p=>{p.layers.splice(to,0,p.layers.splice(s.li,1)[0]);s.li=to;});});
change('layer-name',()=>edit(p=>{p.layers[s.li].name=input('layer-name').value.trim()||'图层';}));
for(const [id,prop] of [['visible','visible'],['locked','locked']] as const)change(id,()=>edit(p=>{p.layers[s.li][prop]=input(id).checked;}));
change('alpha',()=>edit(p=>{p.layers[s.li].opacity=val('alpha');}));
change('fps',()=>edit(p=>{p.fps=num('fps',1,60);}));change('ppu',()=>edit(p=>{p.ppu=num('ppu',1,10000);}));
change('duration',()=>edit(p=>{p.frames[s.fi].durationMs=input('duration').value?num('duration',1,60000):null;}));
change('loop',()=>edit(p=>{p.loop=input('loop').checked;}));
for(const axis of ['x','y'] as const)change('pivot-'+axis,()=>edit(p=>{p.pivot[axis]=num('pivot-'+axis,0,axis==='x'?p.width:p.height);}));
for(const [field,prop,min,max] of [['x','x',-8192,8192],['y','y',-8192,8192],['alpha','opacity',0,1],['scale','scale',.01,32]] as const)change('ref-'+field,()=>edit(p=>{if(p.reference)p.reference[prop]=num('ref-'+field,min,max);}));
on('ref',()=>void locked(async()=>{const file=await files.importPng();if(!file)return;const img=await decode(file.dataUrl);applyAsyncEdit(p=>{p.reference={image:s.store(p,file.dataUrl,img),x:(p.width-img.width)/2,y:(p.height-img.height)/2,scale:1,opacity:.45};});}));
on('clear-ref',()=>edit(p=>{p.reference=null;}));
for(const id of ['onion','onion-layer','prev-count','next-count','prev-color','next-color','onion-alpha','bg'])change(id,()=>paint.refresh());
on('add-frame',()=>edit(p=>{p.frames.splice(++s.fi,0,makeFrame());}));
for(const [id,only] of [['copy-frame',false],['copy-cel',true]] as const)on(id,()=>edit(p=>{const [a,b]=range();duplicateRange(p,a,b,only?s.layer.id:undefined);s.fi=b+1;}));
on('del-frame',()=>edit(p=>{const [a,b]=range();if(b-a+1===p.frames.length)throw Error('至少保留一帧');p.frames.splice(a,b-a+1);s.fi=Math.min(a,p.frames.length-1);}));
for(const [id,dir] of [['earlier',-1],['later',1]] as const)on(id,()=>{const [a,b]=range();if(a+dir<0||b+dir>=s.p.frames.length)return;edit(p=>{const moved=p.frames.splice(a,b-a+1);p.frames.splice(a+dir,0,...moved);s.fi+=dir;});});
on('prev',()=>moveFrame(s.fi-1));on('next',()=>moveFrame(s.fi+1));on('first',()=>moveFrame(0));
input('scrub').oninput=()=>moveFrame(frameAt(s.p,val('scrub')));
on('play',()=>{
 if(play){pause();render();return;}paint.cancel();assist.cancel();play=true;el('play').textContent='暂停';
 const total=startTime(s.p.frames.length),start=performance.now()-(s.fi===s.p.frames.length-1?0:startTime(s.fi));
 const tick=(now:number)=>{if(!play||!active)return;const t=now-start;if(!s.p.loop&&t>=total){pause();moveFrame(s.p.frames.length-1);return;}
  const at=frameAt(s.p,t%total);if(s.fi!==at){s.fi=anchor=at;paint.refresh();timeline();updateTime();input('duration').value=s.frame.durationMs?.toString()??'';}
  input('scrub').value=String(t%total);raf=requestAnimationFrame(tick);
 };paint.refresh();raf=requestAnimationFrame(tick);
});
function history(redo=false){pause();paint.cancel();assist.cancel();if(s.undo(redo)){anchor=s.fi;mark();render();}}
on('undo',()=>history());on('redo',()=>history(true));
async function save(as=false){
 const path=await files.save(s.p,as,revision);if(path){dirty=false;dirtyUI();say('工程已保存到 '+path);}return !!path;
}
async function canReplace(){if(!dirty)return true;const choice=await files.decide();return choice==='discard'||(choice==='save'&&await save());}
on('save',()=>void locked(()=>save().then(()=>{})));on('saveas',()=>void locked(()=>save(true).then(()=>{})));
function dialog(id:string){const d=get<HTMLDialogElement>('vf-'+id+'-dialog');d.returnValue='cancel';d.showModal();return new Promise<boolean>(resolve=>d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true}));}
change('preset',()=>{const v=input('preset').value;if(v!=='custom')input('w').value=input('h').value=v;});
for(const id of ['w','h'])change(id,()=>{input('preset').value='custom';});
on('new',async()=>{pause();if(!await dialog('new'))return;void locked(async()=>{const next=newProject(input('name').value,val('w'),val('h'));if(!await canReplace())return;
 clearTimeout(autosave);await files.reset();await s.replace(next);anchor=0;mark();render();say('新工程已创建');});});
on('open',()=>void locked(async()=>{if(!await canReplace())return;const p=await files.open();if(!p)return;
 clearTimeout(autosave);await s.replace(p);anchor=0;dirty=false;say('已打开 '+p.name);render();}));
function previewAtlas(){
 const cols=Math.max(1,Math.min(128,Math.round(val('cols')||1))),pad=Math.max(0,Math.min(32,val('padding')||0)),rows=Math.ceil(s.p.frames.length/cols);
 const w=(s.p.width+2*pad)*cols,h=(s.p.height+2*pad)*rows;
 el('atlas-size').textContent=w+' × '+h+' px · '+s.p.frames.length+' 张透明 PNG、图集与 manifest.json';
 const c=get<HTMLCanvasElement>('vf-atlas-preview'),g=c.getContext('2d')!,z=Math.min(320/w,160/h);c.width=Math.max(1,Math.ceil(w*z));c.height=Math.max(1,Math.ceil(h*z));
 s.p.frames.forEach((f,i)=>g.drawImage(s.composite(f),((i%cols)*(s.p.width+2*pad)+pad)*z,(Math.floor(i/cols)*(s.p.height+2*pad)+pad)*z,s.p.width*z,s.p.height*z));
}
input('cols').oninput=input('padding').oninput=previewAtlas;
on('export',async()=>{pause();input('cols').value=String(Math.min(s.p.frames.length,Math.ceil(Math.sqrt(s.p.frames.length))));previewAtlas();if(!await dialog('export'))return;
 void locked(async()=>{const dest=await files.export(s.p,{columns:val('cols'),padding:val('padding'),prefix:input('prefix').value});if(dest)say('素材已导出到 '+dest);});});
async function enter(){
 if(active)return;get('ordinary-flow').click();active=true;document.body.classList.add('vfx-active');root.hidden=false;
 get('vfx-flow').setAttribute('aria-pressed','true');get('ordinary-flow').setAttribute('aria-pressed','false');
 if(!initialized){await locked(async()=>{const restored=await files.restore();if(restored){await s.replace(restored);dirty=(await files.status()).dirty;say(dirty?'已恢复自动草稿':'已恢复上次工程');}initialized=true;});}render();
}
function leave(){if(!active)return;root.classList.remove('vf-drop-ready');active=false;pause();paint.cancel();assist.cancel();root.hidden=true;get('vfx-flow').setAttribute('aria-pressed','false');document.body.classList.remove('vfx-active');}
get('vfx-flow').onclick=()=>void enter();for(const b of document.querySelectorAll('.tile-navigation button:not(#vfx-flow)'))b.addEventListener('click',leave);
window.addEventListener('open-dualgrid',leave);window.addEventListener('blur',()=>{paint.cancel();pause();});
files.onClose(()=>locked(async()=>{if(await canReplace()){clearTimeout(autosave);await files.close();}}));
window.addEventListener('keydown',e=>{if(!active||busy||root.querySelector('dialog[open]')||e.target instanceof HTMLElement&&e.target.closest('input,textarea,select,[contenteditable=true]'))return;
 if(e.ctrlKey&&['s','z','y'].includes(e.key.toLowerCase())){e.preventDefault();if(e.key.toLowerCase()==='s')void locked(()=>save(e.shiftKey).then(()=>{}));else history(e.key.toLowerCase()==='y'||e.shiftKey);}
});


on('game-preview',()=>{try{paint.setZoom(num('game-scale',1,10000)/s.p.ppu);}catch(e){fail(e);}});

on('shift',()=>edit(p=>{
 const dx=num('dx',-p.width,p.width),dy=num('dy',-p.height,p.height);
 if(!Number.isInteger(dx)||!Number.isInteger(dy)||(!dx&&!dy))throw Error('请输入非零的整数像素位移');
 if(p.layers.some(l=>l.locked))throw Error('整套移动前请先解锁所有图层');
 const moved=new Map<string,string>();
 for(const f of p.frames)for(const [layer,key] of Object.entries(f.cels)){
  if(!moved.has(key)){const c=s.blank();c.getContext('2d')!.drawImage(s.image(key)!,dx,dy);moved.set(key,s.raster(p,c));}
  f.cels[layer]=moved.get(key)!;
 }
}));
}