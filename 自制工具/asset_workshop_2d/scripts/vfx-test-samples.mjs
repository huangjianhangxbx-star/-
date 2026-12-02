import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PNG} from 'pngjs';
import {encodeProject, decodeProject} from '../desktop/vfx-store.cjs';
import {exportFrames} from '../desktop/vfx-export.cjs';
import {maskFrame, projectPath, tween} from '../desktop/vfx-assist-core.ts';

// Original, test-only authored shapes. Pixel coordinates are independent of the game and of external assets.
const width=144,height=96,count=9;
const root=process.argv[2]||fileURLToPath(new URL('../validation/vfx-fixtures',import.meta.url));
const line={start:{x:10,y:67},control:{x:92,y:-5},end:{x:132,y:48}};
const layers=['暗尾','亮刃','飞片'].map((name,i)=>({id:'layer'+i,name,opacity:1,visible:true,locked:false}));
const blank=()=>new Uint8ClampedArray(width*height*4);
const clamp=x=>Math.max(0,Math.min(1,x));
const xy=(t,a,b,c)=>(1-t)**2*a+2*(1-t)*t*b+t*t*c;
function dab(buf,x,y,r,color) {
  for(let py=Math.max(0,Math.floor(y-r));py<Math.min(height,Math.ceil(y+r+1));py++) {
    for(let px=Math.max(0,Math.floor(x-r));px<Math.min(width,Math.ceil(x+r+1));px++){
      const i=(py*width+px)*4,alpha=Math.round(color[3]*clamp(r+.5-Math.hypot(px+.5-x,py+.5-y)));
      if(alpha<=buf[i+3])continue;
      buf.set([color[0],color[1],color[2],alpha],i);
    }
  }
}
function slashLayer(edge) {
  const buf=blank();
  for(let i=0;i<=400;i++){
    const t=i/400,weight=Math.sin(Math.PI*t)**.78;
    const x=xy(t,line.start.x,line.control.x,line.end.x),y=xy(t,line.start.y,line.control.y,line.end.y);
    dab(buf,x,y+(edge?-1:2.5)*weight,(edge?2.3:5.5)*weight,edge?[210,252,240,255]:[36,143,160,206]);
  }
  return buf;
}
const slashLayers=[slashLayer(false),slashLayer(true)];
const field=projectPath(width,height,line);
function slash(t,tail){
  return [...slashLayers.map(buf=>maskFrame(buf,field,t,{reveal:true,tail,fade:!tail,reverse:false,feather:.1,
    revealTime:[0,.38],tailTime:[.38,1],fadeTime:[.38,1],easing:'linear'})),blank()];
}
function thrust(t) {
  const result=[blank(),blank(),blank()],length=tween(32,108,Math.min(1,t/.58),'out'),fade=clamp((1-t)/.42);
  for(let i=0;i<=240;i++){
    const u=i/240,w=Math.sin(Math.PI*u)**.85;
    const x=15+u*length,y=61-18*u;
    dab(result[0],x,y+2*w,3.8*w,[179,65,49,210*fade]);
    dab(result[1],x,y,1.55*w,[255,225,147,255*fade]);
  }
  if(t>=.5){
    const u=(t-.5)*2, shards=[[11,-13],[-5,-17],[14,5],[-3,12]];
    for(const [dx,dy] of shards)for(let i=0;i<12;i++){
      const l=i/12;
      dab(result[2],120+dx*(u+l*.32),42+dy*(u+l*.32),1.7*(1-l),[255,200,120,255*(1-u)]);
    }
  }
  return result;
}
function pngBytes(rgba){const png=new PNG({width,height});png.data=Buffer.from(rgba);return PNG.sync.write(png);}
await fs.mkdir(root,{recursive:true});
for(const [id,title,render] of [
  ['slash-tail','横劈 · 逐段消退',t=>slash(t,true)],
  ['slash-fade','横劈 · 整体淡出',t=>slash(t,false)],
  ['thrust-shards','突刺 · 延迟飞片',thrust]
]){
  const p={schema:'vfx-frame/1',id:'test-'+id,name:'TEST ONLY · '+title,width,height,ppu:100,pivot:{x:15,y:61},fps:12,loop:true,
    layers,frames:[],images:{},reference:null,brush:null};
  for(let i=0;i<count;i++){
    const cels={};p.frames.push({id:'f'+i,durationMs:i===3?125:null,cels});
    for(const [l,rgba] of render(i/(count-1)).entries()){
      if(!rgba.some((v,n)=>n%4===3&&v)) continue;
      const bytes=pngBytes(rgba),key='p'+createHash('sha256').update(bytes).digest('hex');
      p.images[key]='data:image/png;base64,'+bytes.toString('base64');cels['layer'+l]=key;
    }
  }
  const zip=encodeProject(p);assert.deepEqual(decodeProject(zip),p);
  await fs.writeFile(path.join(root,id+'.vfx.zip'),zip,{flag:'wx'});
  const dir=await exportFrames(root,p,{columns:4,padding:1,prefix:id});
  const manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json')));
  const sheet=PNG.sync.read(await fs.readFile(path.join(dir,manifest.atlas.file)));
  for(const frame of manifest.frames) {
    const single=PNG.sync.read(await fs.readFile(path.join(dir,frame.file)));
    const cell=new PNG({width,height});
    PNG.bitblt(sheet,cell,frame.rect.x,frame.rect.y,width,height,0,0);
    assert.deepEqual(single.data,cell.data);
  }
  console.log(title, manifest.frames.length,'frames verified');
}
