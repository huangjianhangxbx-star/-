import { clamp, fillRegion, selectionBounds, sampleSegment, type Point, type Rect } from './vfx-paint-math.ts';

export interface PaintAPI {
  size(): {width:number;height:number};
  current(): HTMLCanvasElement;
  background(): HTMLCanvasElement;
  foreground(): HTMLCanvasElement;
  opacity(): number;
  editable(): boolean;
  commit(canvas:HTMLCanvasElement): void;
  pivot(): Point;
  setPivot(x:number,y:number): void;
  beforeEdit(): void;
  message(text:string): void;
  setBrush(pngDataUrl:string): void;
  brush(): HTMLImageElement|null;
  importLayer(canvas:HTMLCanvasElement,sourcePng:string): void;
}

type Tool='brush'|'eraser'|'pick'|'fill'|'line'|'curve'|'select'|'transform'|'hand'|'pivot';
type Sample=Point & {p:number};
type Pose={x:number;y:number;sx:number;sy:number;angle:number};
type Placement={pixels:HTMLCanvasElement; hole?:Rect; sourcePng?:string; pose:Pose};
type Drag={id:number; start:Point; previous:Sample; spacing:number; mode:Tool|'poseMove'|'poseScale'|'poseRotate'; control?:number; startPose?:Pose; pivotPreview?:Point};
const tools:Record<Tool,string>={
  brush:'画笔',eraser:'橡皮',pick:'取色',fill:'填充',line:'直线',curve:'曲线',
  select:'框选',transform:'变形',hand:'平移',pivot:'挂点'
};
function buffer(w:number,h:number){
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
const context=(c:HTMLCanvasElement)=>c.getContext('2d')!;
const pointDistance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
function crop(source:HTMLCanvasElement,r:Rect){
  const c=buffer(r.width,r.height);context(c).drawImage(source,r.x,r.y,r.width,r.height,0,0,r.width,r.height);return c;
}
function rectOf(c:HTMLCanvasElement):Rect{return {x:0,y:0,width:c.width,height:c.height};}
function transformedPoint(local:Point,pose:Pose):Point {
  const rad=pose.angle*Math.PI/180,x=local.x*pose.sx,y=local.y*pose.sy;
  return {x:pose.x+x*Math.cos(rad)-y*Math.sin(rad),y:pose.y+x*Math.sin(rad)+y*Math.cos(rad)};
}
function html(properties:string,label:string,type:string,value:string,limits=''){
  return '<label>'+label+'<input data-vp="'+properties+'" type="'+type+'" value="'+value+'" '+limits+'></label>';
}

export function mountPaint(host:HTMLElement,api:PaintAPI){
  host.classList.add('vfx-paint');
  host.innerHTML=`
    <div class="vfx-tools" role="toolbar" aria-label="绘画工具">
      ${Object.entries(tools).map(([k,v])=>'<button type="button" data-tool="'+k+'">'+v+'</button>').join('')}
    </div>
    <div class="vfx-properties" data-vp="brushProps">
      ${html('color','颜色','color','#8bdcf8')}${html('diameter','直径 px','number','18','min="1" max="512"')}
      ${html('alpha','不透明度 %','number','100','min="1" max="100"')}
      ${html('hardness','硬度 %','number','88','min="0" max="100"')}
      ${html('spacing','间距 %','number','12','min="1" max="200"')}
      <label>笔尖<select data-vp="tip"><option value="round">圆笔</option><option value="tint">PNG 着色</option><option value="stamp">PNG 原色</option></select></label>
      <button data-vp="loadBrush">导入笔尖</button><input hidden id="vfx-brush-file" type="file" accept="image/png">
    </div>
    <div hidden data-vp="fillProps">${html('tolerance','相邻填充容差','number','12','min="0" max="255"')}</div>
    <div class="vfx-placement" data-vp="selectionProps" hidden>
      <button data-vp="copy">复制像素</button><button data-vp="paste">粘贴副本</button><button data-vp="remove">清空选区</button><button data-vp="deselect">取消选区</button>
    </div>
    <div class="vfx-placement" data-vp="poseProps" hidden>
      ${html('px','中心 X','number','0')}${html('py','Y','number','0')}
      ${html('sx','宽 %','number','100','step="1"')}${html('sy','高 %','number','100','step="1"')}
      ${html('angle','旋转 °','number','0')}
      <button data-vp="flipX">水平镜像</button><button data-vp="flipY">垂直镜像</button>
    </div>
    <div class="vfx-properties" data-vp="applyProps" hidden>
      <button data-vp="apply" class="primary">确认写入</button><button data-vp="discard">取消预览</button>
      <span class="vfx-tool-caption" data-vp="previewHint"></span>
    </div>
    <div class="vfx-viewport" tabindex="0" aria-label="特效画布视口">
      <div class="vfx-stage"><canvas id="vfx-ink" aria-label="特效绘画画布"></canvas><canvas class="vfx-guide" aria-hidden="true"></canvas></div>
    </div>
    <div class="vfx-viewbar">
      <button data-vp="fit">适合窗口</button><button data-vp="actual">100%</button><span data-zoom-label></span>
      <label><input data-vp="guides" type="checkbox" checked>挂点</label>
      <button data-vp="loadLayer">导入 PNG 图层</button><input hidden id="vfx-layer-file" type="file" accept="image/png">
    </div>`;
  const get=<T extends HTMLElement>(key:string)=>host.querySelector<T>('[data-vp="'+key+'"]')!;
  const input=(k:string)=>get<HTMLInputElement>(k);
  const number=(k:string,min:number,max:number,def:number)=>clamp(Number.isFinite(input(k).valueAsNumber)?input(k).valueAsNumber:def,min,max);
  const viewport=host.querySelector<HTMLElement>('.vfx-viewport')!;
  const stage=host.querySelector<HTMLElement>('.vfx-stage')!,screen=host.querySelector<HTMLCanvasElement>('#vfx-ink')!;
  const guide=host.querySelector<HTMLCanvasElement>('.vfx-guide')!;
  let tool:Tool='brush',selection:Rect|null=null,placement:Placement|null=null,clip:HTMLCanvasElement|null=null;
  let curve:Point[]|null=null,drag:Drag|null=null,cursor:Point|null=null,space=false;
  let zoom=1,pan:Point={x:0,y:0},autoFit=true,pending=0,importToken=0;
  let base=buffer(1,1),back=base,front=base,working:HTMLCanvasElement|null=null,dabs=buffer(1,1);
  let tipCache:{source:HTMLImageElement;mode:string;color:string;canvas:HTMLCanvasElement}|null=null;
  const fullRect=()=>rectOf(base);
  const selectionRect=()=>selection||fullRect();
  function writable(){if(api.editable())return true;api.message('请先显示并解锁当前绘画层。');return false;}
  function position(){
    stage.style.width=base.width+'px';stage.style.height=base.height+'px';
    stage.style.transform='translate('+pan.x+'px,'+pan.y+'px) scale('+zoom+')';
    host.querySelector<HTMLElement>('[data-zoom-label]')!.textContent=Math.round(zoom*100)+'%';
  }
  function fit(){
    if(viewport.clientWidth<1||viewport.clientHeight<1)return;
    zoom=clamp(Math.min((viewport.clientWidth-24)/base.width,(viewport.clientHeight-24)/base.height),.03,12);
    pan={x:(viewport.clientWidth-base.width*zoom)/2,y:(viewport.clientHeight-base.height*zoom)/2};
    autoFit=true;position();schedule();
  }
  function zoomAt(next:number,anchor:Point){
    next=clamp(next,.03,24);
    const ratio=next/zoom;
    pan={x:anchor.x-(anchor.x-pan.x)*ratio,y:anchor.y-(anchor.y-pan.y)*ratio};
    zoom=next;autoFit=false;position();schedule();
  }
  function world(e:PointerEvent):Sample {
    const box=screen.getBoundingClientRect();
    return {x:(e.clientX-box.left)*screen.width/box.width,y:(e.clientY-box.top)*screen.height/box.height,
      p:e.pointerType==='pen'?clamp(e.pressure||0.03,.03,1):1};
  }
  function syncControls(){
    for(const b of host.querySelectorAll<HTMLButtonElement>('[data-tool]')){
      b.setAttribute('aria-pressed',String(tool===b.dataset.tool));
    }
    get('brushProps').hidden=!['brush','eraser','line','curve','fill','pick'].includes(tool);
    get('fillProps').hidden=tool!=='fill';get('poseProps').hidden=!placement;
    get('selectionProps').hidden=tool!=='select'&&tool!=='transform';
    get('applyProps').hidden=!placement&&tool!=='curve';
    get<HTMLButtonElement>('apply').disabled=!placement&&!curve;
    get<HTMLButtonElement>('discard').disabled=!placement&&!curve;
    get('previewHint').textContent=tool==='curve'?'拖动中间控制点调整弧线。':placement?.sourcePng?'原尺寸居中。拖动定位或调整宽高，画布之外的部分在确认时裁去。':'拖动内容平移，右下手柄缩放，上方手柄旋转。';
    if(placement){
      const p=placement.pose;
      for(const [k,v] of Object.entries({px:p.x,py:p.y,sx:p.sx*100,sy:p.sy*100,angle:p.angle})){
        if(document.activeElement!==input(k))input(k).value=String(Math.round(v*100)/100);
      }
    }
    viewport.style.cursor=space||tool==='hand'?'grab':'crosshair';
  }
  function renderLayer(target:HTMLCanvasElement,includeSource=true){
    const g=context(target);g.clearRect(0,0,target.width,target.height);
    if(includeSource)g.drawImage(base,0,0);
    if(placement){
      const {pixels,hole,pose}=placement;
      if(hole)g.clearRect(hole.x,hole.y,hole.width,hole.height);
      g.save();g.translate(pose.x,pose.y);g.rotate(pose.angle*Math.PI/180);g.scale(pose.sx,pose.sy);
      g.drawImage(pixels,-pixels.width/2,-pixels.height/2);g.restore();
    }else if(working){
      g.save();
      if(selection){g.beginPath();g.rect(selection.x,selection.y,selection.width,selection.height);g.clip();}
      g.globalAlpha=number('alpha',1,100,100)/100;
      g.globalCompositeOperation=tool==='eraser'?'destination-out':'source-over';
      g.drawImage(dabs,0,0);g.restore();
    }
  }
  function handles(){
    if(!placement)return [];
    const {pixels,pose}=placement;
    return [
      transformedPoint({x:pixels.width/2,y:pixels.height/2},pose),
      transformedPoint({x:0,y:-pixels.height/2-20/(zoom*Math.abs(pose.sy))},pose)
    ];
  }
  function drawGuides(){
    const g=context(guide);g.clearRect(0,0,guide.width,guide.height);g.lineWidth=1.5/zoom;
    function handle(p:Point){g.fillStyle='#292d3b';g.strokeStyle='#a6eafa';g.beginPath();g.arc(p.x,p.y,4/zoom,0,Math.PI*2);g.fill();g.stroke();}
    if(input('guides').checked){
      const p=drag?.pivotPreview||api.pivot(),d=9/zoom;
      g.strokeStyle='#ffbc62';g.beginPath();g.moveTo(p.x-d,p.y);g.lineTo(p.x+d,p.y);g.moveTo(p.x,p.y-d);g.lineTo(p.x,p.y+d);g.stroke();
    }
    if(placement){
      const {pixels,pose}=placement;
      g.save();g.translate(pose.x,pose.y);g.rotate(pose.angle*Math.PI/180);
      const w=pixels.width*pose.sx,h=pixels.height*pose.sy;g.strokeStyle='#91dce6';g.strokeRect(-w/2,-h/2,w,h);g.restore();
      handles().forEach(handle);
    }else if(selection){
      g.strokeStyle='#88d8ef';g.setLineDash([5/zoom,3/zoom]);g.strokeRect(selection.x,selection.y,selection.width,selection.height);g.setLineDash([]);
    }
    if(curve){
      g.strokeStyle='#87cbd4';g.beginPath();g.moveTo(curve[0].x,curve[0].y);g.lineTo(curve[1].x,curve[1].y);g.lineTo(curve[2].x,curve[2].y);g.stroke();
      curve.forEach(handle);
    }
    if(cursor&&(tool==='brush'||tool==='eraser')&&!space){
      g.strokeStyle='#fafafa';g.lineWidth=1/zoom;g.beginPath();g.arc(cursor.x,cursor.y,number('diameter',1,512,18)/2,0,Math.PI*2);g.stroke();
    }
  }
  function draw(){
    pending=0;
    if(!host.getClientRects().length)return;
    const g=context(screen);g.clearRect(0,0,screen.width,screen.height);g.drawImage(back,0,0);
    const imported=!!placement?.sourcePng;
    if(working)renderLayer(working,!imported);
    g.globalAlpha=api.opacity();g.drawImage(!imported&&working?working:base,0,0);g.globalAlpha=1;
    g.drawImage(front,0,0);
    if(imported&&working)g.drawImage(working,0,0);
    drawGuides();
  }
  function schedule(){if(!pending)pending=requestAnimationFrame(draw);}
  function release(){
    const previous=drag;drag=null;
    if(previous&&viewport.hasPointerCapture(previous.id))viewport.releasePointerCapture(previous.id);
  }
  function clearPreview(){release();working=null;placement=null;curve=null;syncControls();schedule();}
  function cancel(){importToken++;space=false;cursor=null;clearPreview();}
  function refresh(){
    const oldBase=base;const size=api.size();
    base=api.current();back=api.background();front=api.foreground();
    if(base!==oldBase && (drag||placement||curve))clearPreview();
    if(rectOf(screen).width!==size.width||screen.height!==size.height){
      for(const c of [screen,guide,dabs]){c.width=size.width;c.height=size.height;}
      selection=null;clearPreview();autoFit=true;
    }
    if(autoFit)fit();else position();
    syncControls();schedule();
  }
  const observe=new ResizeObserver(()=>{if(autoFit)fit();else schedule();});
  observe.observe(viewport);
  function editBuffer(){working=buffer(base.width,base.height);context(dabs).clearRect(0,0,dabs.width,dabs.height);}
  function commit(){
    if(!working||(!placement?.sourcePng&&!writable()))return;
    const result=buffer(base.width,base.height), imported=placement?.sourcePng;
    renderLayer(result,!imported);
    clearPreview();
    if(imported)api.importLayer(result,imported);else api.commit(result);
  }
  function brushTip(){
    const mode=get<HTMLSelectElement>('tip').value,image=api.brush(),color=input('color').value;
    if(mode==='round'||!image||tool==='eraser')return null;
    if(!tipCache||tipCache.source!==image||tipCache.mode!==mode||tipCache.color!==color){
      // A source may be larger than the largest supported brush footprint.
      const scale=Math.min(1,512/Math.max(image.width,image.height));
      const c=buffer(Math.max(1,Math.round(image.width*scale)),Math.max(1,Math.round(image.height*scale))),g=context(c);
      g.drawImage(image,0,0,c.width,c.height);
      if(mode==='tint'){g.globalCompositeOperation='source-in';g.fillStyle=color;g.fillRect(0,0,c.width,c.height);}
      tipCache={source:image,mode,color,canvas:c};
    }
    return tipCache.canvas;
  }
  function dab(x:number,y:number,pressure:number){
    const size=Math.max(.4,number('diameter',1,512,18)*pressure),g=context(dabs),tip=brushTip();
    if(tip){
      const scale=size/Math.max(tip.width,tip.height),w=tip.width*scale,h=tip.height*scale;
      g.drawImage(tip,x-w/2,y-h/2,w,h);return;
    }
    const r=size/2,color=input('color').value,hard=number('hardness',0,100,88)/100;
    if(hard===1)g.fillStyle=color;
    else{
      const gr=g.createRadialGradient(x,y,r*hard,x,y,r);gr.addColorStop(0,color);gr.addColorStop(1,color+'00');g.fillStyle=gr;
    }
    g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill();
  }
  function interval(a:number,b:number){
    const size=number('diameter',1,512,18);
    const spacing=brushTip()?number('spacing',1,200,12):Math.min(35,number('spacing',1,200,12));
    return Math.max(.35,size*spacing/100*Math.min(a,b));
  }
  function drawShape(a:Point,b:Point,c?:Point){
    context(dabs).clearRect(0,0,dabs.width,dabs.height);
    const count=c?Math.max(2,Math.ceil((pointDistance(a,b)+pointDistance(b,c))/4)):1;
    const step=interval(1,1);let remain=step,previous={...a,p:1};dab(a.x,a.y,1);
    for(let i=1;i<=count;i++){
      const t=i/count,q=1-t;
      const next=c?{x:q*q*a.x+2*q*t*b.x+t*t*c.x,y:q*q*a.y+2*q*t*b.y+t*t*c.y,p:1}:{...b,p:1};
      remain=sampleSegment(previous,next,step,remain,dab);previous=next;
    }
    dab(previous.x,previous.y,1);schedule();
  }
  function transform(pixels:HTMLCanvasElement,at:Point,hole?:Rect,sourcePng?:string){
    clearPreview();editBuffer();tool='transform';
    placement={pixels,hole,sourcePng,pose:{x:at.x,y:at.y,sx:1,sy:1,angle:0}};syncControls();schedule();
  }
  function choose(next:Tool){
    api.beforeEdit();clearPreview();tool=next;
    if(next==='transform'&&writable()){
      const r=selectionRect();transform(crop(base,r),{x:r.x+r.width/2,y:r.y+r.height/2},r);
    }
    syncControls();schedule();
  }
  function copy(){const r=selectionRect();clip=crop(base,r);api.message('已复制 '+r.width+' × '+r.height+' 像素，可粘贴到其他帧或图层。');}
  function paste(){api.beforeEdit();if(!clip){api.message('请先复制选区像素。');return;}if(writable())transform(clip,selection?{x:selection.x+clip.width/2,y:selection.y+clip.height/2}:api.pivot());}
  function remove(){api.beforeEdit();if(!selection||!writable())return;
    const c=crop(base,fullRect());context(c).clearRect(selection.x,selection.y,selection.width,selection.height);
    clearPreview();api.commit(c);
  }
  function start(e:PointerEvent){
    if(drag||(![0,1].includes(e.button)))return;
    api.beforeEdit();
    const p=world(e),panMode=space||e.button===1||tool==='hand';
    viewport.focus({preventScroll:true});
    if(!panMode && (p.x<0||p.y<0||p.x>=base.width||p.y>=base.height))return;
    if(!panMode && !['pick','select','pivot'].includes(tool)&&!placement?.sourcePng&&!writable())return;
    e.preventDefault();
    if(!panMode&&tool==='pick'){
      const rgba=context(base).getImageData(Math.floor(p.x),Math.floor(p.y),1,1).data;
      input('color').value='#'+Array.from(rgba.slice(0,3),v=>v.toString(16).padStart(2,'0')).join('');
      api.message('当前层取色 '+input('color').value+' · Alpha '+rgba[3]);syncControls();return;
    }
    if(!panMode&&tool==='fill'){
      const c=crop(base,fullRect()),g=context(c),pixels=g.getImageData(0,0,c.width,c.height);
      const color=input('color').value;const rgba=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16));
      rgba.push(Math.round(number('alpha',1,100,100)*2.55));
      if(fillRegion(pixels.data,c.width,c.height,p,rgba,number('tolerance',0,255,12),selectionRect())){
        g.putImageData(pixels,0,0);api.commit(c);
      }return;
    }
    drag={id:e.pointerId,start:p,previous:p,spacing:interval(p.p,p.p),mode:panMode?'hand':tool};
    viewport.setPointerCapture(e.pointerId);
    if(panMode){drag.start={x:e.clientX-pan.x,y:e.clientY-pan.y};return;}
    if(tool==='brush'||tool==='eraser'){editBuffer();dab(p.x,p.y,p.p);}
    if(tool==='line'){editBuffer();drawShape(p,p);}
    if(tool==='curve'){
      if(curve){
        drag.control=curve.map((v,i)=>({i,d:pointDistance(v,p)})).sort((a,b)=>a.d-b.d)[0].i;
      }else{
        editBuffer();curve=[p,p,p];drag.control=2;
      }
    }
    if(tool==='select')selection=selectionBounds(p,p,base.width,base.height);
    if(tool==='pivot')drag.pivotPreview=p;
    if(tool==='transform'&&placement){
      const [scaleHandle,rotateHandle]=handles();
      drag.mode=pointDistance(rotateHandle,p)*zoom<=10?'poseRotate':
        pointDistance(scaleHandle,p)*zoom<=10?'poseScale':'poseMove';
      drag.startPose={...placement.pose};
    }
    syncControls();schedule();
  }
  function move(e:PointerEvent){
    if(drag&&e.pointerId!==drag.id)return;
    const p=world(e);cursor=p;
    if(!drag){schedule();return;}
    if(drag.mode==='hand'){
      pan={x:e.clientX-drag.start.x,y:e.clientY-drag.start.y};autoFit=false;position();return;
    }
    const a=drag.start;
    if(drag.mode==='brush'||drag.mode==='eraser'){
      const events=e.type==='pointermove'?e.getCoalescedEvents?.():null;
      for(const event of events?.length?events:[e]){
        const sample=world(event),step=interval(drag.previous.p,sample.p);
        drag.spacing=sampleSegment(drag.previous,sample,step,Math.min(step,drag.spacing),dab);
        drag.previous=sample;
      }
    }
    if(drag.mode==='line')drawShape(a,p);
    if(drag.mode==='curve'&&curve){
      // Until a bend is positioned, its control follows the endpoint midpoint.
      const middle=drag.control===2&&pointDistance(curve[1],{x:(curve[0].x+curve[2].x)/2,y:(curve[0].y+curve[2].y)/2})<.001;
      curve[drag.control!]=p;
      if(middle)curve[1]={x:(curve[0].x+p.x)/2,y:(curve[0].y+p.y)/2};
      drawShape(curve[0],curve[1],curve[2]);
    }
    if(drag.mode==='select')selection=selectionBounds(a,p,base.width,base.height);
    if(drag.mode==='pivot')drag.pivotPreview={x:Math.round(clamp(p.x,0,base.width)),y:Math.round(clamp(p.y,0,base.height))};
    if(placement&&drag.startPose){
      const original=drag.startPose,t=placement.pose;
      if(drag.mode==='poseMove'){t.x=original.x+p.x-a.x;t.y=original.y+p.y-a.y;}
      if(drag.mode==='poseRotate')t.angle=original.angle+
        (Math.atan2(p.y-t.y,p.x-t.x)-Math.atan2(a.y-t.y,a.x-t.x))*180/Math.PI;
      if(drag.mode==='poseScale'){
        const ratio=clamp(pointDistance(p,t)/Math.max(.01,pointDistance(a,t)),.02,32);
        t.sx=clamp(original.sx*ratio,-32,32);t.sy=clamp(original.sy*ratio,-32,32);
      }
      syncControls();
    }
    schedule();
  }
  function end(e:PointerEvent){
    if(!drag||drag.id!==e.pointerId)return;
    const active=drag;move(e);release();
    if(active.mode==='brush'||active.mode==='eraser'||active.mode==='line')commit();
    if(active.mode==='pivot'&&active.pivotPreview)api.setPivot(active.pivotPreview.x,active.pivotPreview.y);
    if(selection&&(!selection.width||!selection.height))selection=null;
    schedule();
  }
  function interrupted(){
    space=false;cursor=null;
    if(drag)clearPreview();
    syncControls();schedule();
  }
  viewport.addEventListener('pointerdown',start);viewport.addEventListener('pointermove',move);
  viewport.addEventListener('pointerup',end);viewport.addEventListener('pointercancel',interrupted);
  viewport.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId)interrupted();});
  viewport.addEventListener('pointerleave',()=>{if(!drag){cursor=null;schedule();}});
  viewport.addEventListener('wheel',e=>{
    e.preventDefault();const r=viewport.getBoundingClientRect();
    zoomAt(zoom*Math.exp(-clamp(e.deltaY,-240,240)*.0018),{x:e.clientX-r.left,y:e.clientY-r.top});
  },{passive:false});
  window.addEventListener('blur',interrupted);
  window.addEventListener('keyup',e=>{if(e.code==='Space'&&space){space=false;syncControls();}});
  window.addEventListener('keydown',e=>{
    if(!host.getClientRects().length||e.isComposing||e.altKey||e.defaultPrevented)return;
    if(e.target instanceof Element&&e.target.closest('input,textarea,select,[contenteditable=true],dialog'))return;
    if(document.querySelector('dialog[open]'))return;
    if(e.code==='Space'){if(e.target instanceof HTMLButtonElement)return;e.preventDefault();space=true;syncControls();return;}
    const key=e.key.toLowerCase(),mod=e.ctrlKey||e.metaKey;
    if(mod&&key==='c'&&selection){e.preventDefault();copy();return;}
    if(mod&&key==='v'&&clip){e.preventDefault();paste();return;}
    if(mod)return;
    if(key==='enter'&&(curve||placement)){e.preventDefault();commit();return;}
    if(key==='escape'){clearPreview();selection=null;return;}
    if(key==='delete'&&selection){e.preventDefault();remove();return;}
    const keys:Record<string,Tool>={b:'brush',e:'eraser',i:'pick',g:'fill',m:'select',v:'transform',h:'hand'};
    if(keys[key]){e.preventDefault();choose(keys[key]);}
  });
  for(const b of host.querySelectorAll<HTMLButtonElement>('[data-tool]'))b.onclick=()=>choose(b.dataset.tool as Tool);
  get('copy').onclick=copy;get('paste').onclick=paste;get('remove').onclick=remove;
  get('deselect').onclick=()=>{clearPreview();selection=null;schedule();};
  get('apply').onclick=commit;get('discard').onclick=clearPreview;
  get('flipX').onclick=()=>{if(placement)placement.pose.sx*=-1;syncControls();schedule();};
  get('flipY').onclick=()=>{if(placement)placement.pose.sy*=-1;syncControls();schedule();};
  get('poseProps').addEventListener('input',()=>{
    if(!placement)return;
    const x=number('sx',-3200,3200,100),y=number('sy',-3200,3200,100);
    placement.pose={x:number('px',-16384,16384,0),y:number('py',-16384,16384,0),
      sx:(x||1)/100,sy:(y||1)/100,angle:number('angle',-3600,3600,0)};
    schedule();
  });
  get('brushProps').addEventListener('input',()=>{
    if(curve)drawShape(curve[0],curve[1],curve[2]);schedule();
  });
  get('fit').onclick=fit;
  const center=()=>({x:viewport.clientWidth/2,y:viewport.clientHeight/2});
  get('actual').onclick=()=>zoomAt(1,center());
  input('guides').onchange=schedule;
  for(const target of ['brush','layer'] as const){
    const file=host.querySelector<HTMLInputElement>('#vfx-'+target+'-file')!;
    get(target==='brush'?'loadBrush':'loadLayer').onclick=()=>file.click();
    file.onchange=async()=>{
      const source=file.files?.[0];file.value='';if(!source)return;
      const token=++importToken;
      try{
        if(source.size>16*1024*1024)throw Error('PNG 文件上限为 16 MiB。');
        const bytes=new DataView(await source.slice(0,24).arrayBuffer());
        if(bytes.byteLength<24||bytes.getUint32(0)!==0x89504e47||bytes.getUint32(4)!==0x0d0a1a0a||bytes.getUint32(12)!==0x49484452)throw Error('请选择有效的 PNG 文件。');
        const w=bytes.getUint32(16),h=bytes.getUint32(20);
        if(!w||!h||w>4096||h>4096||w*h>4194304)throw Error('PNG 限制为单边 4096 像素，总像素 4194304。');
        const url=await new Promise<string>((ok,fail)=>{const r=new FileReader();r.onload=()=>ok(String(r.result));r.onerror=fail;r.readAsDataURL(new Blob([source],{type:'image/png'}));});
        const image=new Image();image.src=url;await image.decode();
        if(token!==importToken||!host.getClientRects().length)return;
        api.beforeEdit();
        if(target==='brush'){
          api.setBrush(url);get<HTMLSelectElement>('tip').value='tint';choose('brush');api.message('已载入 PNG 笔尖，可切换着色或原色模式。');
        }else{
          const c=buffer(w,h);context(c).drawImage(image,0,0);
          transform(c,{x:base.width/2,y:base.height/2},undefined,url);
        }
      }catch(err){if(token===importToken)api.message(err instanceof Error?err.message:'无法读取 PNG。');}
    };
  }
  refresh();
  return {refresh,cancel,setZoom:(value:number)=>zoomAt(value,center())};
}
