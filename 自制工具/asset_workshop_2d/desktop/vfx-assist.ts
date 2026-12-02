import {maskFrame, projectPath, tween, type Easing, type MaskOptions, type Point} from './vfx-assist-core.ts';

export interface AssistAPI {
  source():HTMLCanvasElement;
  label():string;
  editable():boolean;
  maxFrames():number;
  commit(canvases:HTMLCanvasElement[]):void;
  message(text:string):void;
}

const numeric = (name:string,value:number,min:number,max:number,step=1) =>
  `<input name="${name}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" required>`;
const timingRow = (name:string,label:string,start:number,end:number,on:boolean) =>
  `<tr><th><label><input type="checkbox" name="${name}" ${on?'checked':''}> ${label}</label></th><td>${numeric(name+'From',start,0,100)}</td><td>${numeric(name+'To',end,0,100)}</td></tr>`;
const transformRow = (name:string,label:string,start:number,end:number,min:number,max:number) =>
  `<tr><th>${label}</th><td>${numeric(name+'From',start,min,max)}</td><td>${numeric(name+'To',end,min,max)}</td></tr>`;
const easingChoices = '<option value="linear">匀速</option><option value="smooth">缓入缓出</option><option value="in">缓入</option><option value="out">缓出</option>';
const canvasOf = (w:number,h:number) => {const c=document.createElement('canvas');c.width=w;c.height=h;return c;};

export function mountAssist(host:HTMLElement,api:AssistAPI) {
  const launch=document.createElement('button');
  launch.type='button'; launch.id='vfx-assist-open'; launch.textContent='生成中间帧…';
  host.append(launch);
  const dialog=document.createElement('dialog'); dialog.className='vfx-assist';dialog.setAttribute('aria-labelledby','vfx-assist-title');
  dialog.innerHTML=`<header><h2 id="vfx-assist-title">生成中间帧</h2><span data-source></span><button type="button" data-close aria-label="关闭生成预览">关闭</button></header>
  <div class="va-body">
   <div class="va-art"><div class="va-stage"><canvas id="vfx-assist-preview" aria-label="候选帧和路径预览"></canvas></div>
    <label class="va-position">预览第 <output data-index></output> 张<input type="range" name="cursor" min="1" max="8" value="5"></label>
    <label class="va-check" data-guide><input type="checkbox" name="guides" checked> 显示路径手柄</label><p data-instructions></p><p data-range></p>
   </div>
   <div class="va-settings">
    <label>生成方式<select name="mode"><option value="mask">沿路径展开与消退</option><option value="transform">位移、旋转与缩放</option></select></label>
    <label>插入帧数${numeric('count',8,2,64)}</label>
    <div data-mask>
     <label>路径<select name="shape"><option value="curve">二次曲线</option><option value="line">直线</option></select></label>
     <label class="va-check"><input type="checkbox" name="reverse"> 反转路径方向</label>
     <table><thead><tr><th>操作</th><th>开始 %</th><th>结束 %</th></tr></thead><tbody>
     ${timingRow('reveal','展开',0,60,true)}${timingRow('tail','逐段消退',45,100,true)}${timingRow('fade','整体淡出',30,100,false)}</tbody></table>
     <label>边界柔度（路径长度 %）${numeric('feather',7,0,100)}</label>
     <label>整体透明度曲线<select name="alphaEase">${easingChoices}</select></label>
    </div>
    <div data-transform hidden>
     <table><thead><tr><th>变换</th><th>起点</th><th>终点</th></tr></thead><tbody>
       ${transformRow('dx','水平位移 px',0,40,-8192,8192)}${transformRow('dy','垂直位移 px',0,0,-8192,8192)}
       ${transformRow('angle','旋转 °',0,0,-1080,1080)}${transformRow('sx','宽度 %',70,115,1,800)}
       ${transformRow('sy','高度 %',100,100,1,800)}${transformRow('opacity','透明度 %',100,60,0,100)}
     </tbody></table>
     <label>缓动<select name="motionEase">${easingChoices}</select></label>
    </div>
    <p role="status" data-error></p>
   </div>
  </div><footer><button type="button" data-close>取消</button><button type="button" class="primary" id="vfx-assist-apply">插入候选帧</button></footer>`;
  host.append(dialog);
  const el=<T extends HTMLElement=HTMLElement>(s:string)=>dialog.querySelector<T>(s)!;
  const input=(name:string)=>el<HTMLInputElement>(`[name="${name}"]`);
  const num=(name:string)=>Number(input(name).value);
  const val=(name:string)=>input(name).value;
  const checked=(name:string)=>input(name).checked;
  const interval=(name:string):[number,number]=>[num(name+'From')/100,num(name+'To')/100];
  const preview=el<HTMLCanvasElement>('#vfx-assist-preview'),apply=el<HTMLButtonElement>('#vfx-assist-apply');
  const path:{start:Point;control:Point;end:Point}={start:{x:0,y:0},control:{x:0,y:0},end:{x:0,y:0}};
  const candidate=canvasOf(1,1);
  let frozen:HTMLCanvasElement|null=null, pixels:ImageData|null=null, field:Float32Array|null=null;
  let center:Point={x:0,y:0}, drag:keyof typeof path|null=null, queued=0, frameLimit=0;
  const isMask=()=>val('mode')==='mask';
  const curve=()=>val('shape')==='curve';
  const handles=():(keyof typeof path)[]=>curve()?['start','control','end']:['start','end'];

  function options():MaskOptions {
    return {reveal:checked('reveal'),fade:checked('fade'),tail:checked('tail'),reverse:checked('reverse'),
      feather:num('feather')/100, revealTime:interval('reveal'),fadeTime:interval('fade'),tailTime:interval('tail'),
      easing:val('alphaEase') as Easing};
  }
  function problem() {
    if(!api.editable()) return '请选择可编辑的图层。';
    if(!input('count').validity.valid || num('count')>frameLimit) return `这次可以生成 2 至 ${frameLimit} 帧。`;
    const group = el(isMask()?'[data-mask]':'[data-transform]');
    for (const control of group.querySelectorAll<HTMLInputElement>('input[type=number]')){
      if (!control.validity.valid) return '请按输入框的范围填写数值。';
    }
    if(isMask()){
      if(!['reveal','tail','fade'].some(checked)) return '请至少启用一种展开或消退操作。';
      for (const effect of ['reveal','tail','fade']) {
        if(checked(effect) && num(effect+'To')<num(effect+'From')) return '每种操作的结束时间须大于或等于开始时间。';
      }
    }
    return '';
  }
  function renderFrame(g:CanvasRenderingContext2D,t:number) {
    if(!frozen || !pixels) throw new Error('请重新选择源图层。');
    if(isMask()){
      if(!field) field=projectPath(pixels.width,pixels.height,{...path,control:curve()?path.control:undefined},pixels.data);
      g.putImageData(new ImageData(maskFrame(pixels.data,field,t,options()),pixels.width,pixels.height),0,0);
      return;
    }
    const value=(name:string)=>tween(num(name+'From'),num(name+'To'),t,val('motionEase') as Easing);
    g.save();
    g.translate(center.x+value('dx'),center.y+value('dy'));
    g.rotate(value('angle')*Math.PI/180); g.scale(value('sx')/100,value('sy')/100);
    g.globalAlpha=value('opacity')/100;
    g.drawImage(frozen,-center.x,-center.y);
    g.restore();
  }
  function showPath(g:CanvasRenderingContext2D) {
    const unit=frozen!.width/preview.getBoundingClientRect().width;
    g.save();g.lineWidth=1.5*unit; g.strokeStyle='#ffbe6c';g.setLineDash([5*unit,4*unit]);
    g.beginPath();g.moveTo(path.start.x,path.start.y);
    if(curve())g.quadraticCurveTo(path.control.x,path.control.y,path.end.x,path.end.y);
    else g.lineTo(path.end.x,path.end.y);
    g.stroke();g.setLineDash([]);g.font=`bold ${12*unit}px sans-serif`;
    const names={start:checked('reverse')?'终':'起',control:'弯',end:checked('reverse')?'起':'终'};
    for(const key of handles()){
      const p=path[key];g.fillStyle=key==='control'?'#85c7d3':'#ffd591';g.beginPath();g.arc(p.x,p.y,5*unit,0,Math.PI*2);g.fill();
      g.strokeStyle='#231d19';g.stroke();g.lineWidth=3*unit;
      const lx=Math.min(p.x+7*unit,frozen!.width-16*unit),ly=Math.max(p.y-6*unit,14*unit);
      g.strokeText(names[key],lx,ly);g.fillText(names[key],lx,ly);
    }
    g.restore();
  }
  function draw() {
    queued=0;
    if(!dialog.open || !frozen) return;
    const mask=isMask(),count=Math.max(2,Math.min(frameLimit,num('count')||2));
    el('[data-mask]').hidden=!mask;el('[data-transform]').hidden=mask;
    input('cursor').max=String(count);
    const index=num('cursor');el('[data-index]').textContent=String(index);
    el('[data-range]').textContent=`插入到源帧之后，共 ${count} 张。其他绘画层沿用源帧内容。`;
    el('[data-instructions]').textContent=mask?'拖动起点、终点和弯点贴合笔势。像素跟随最近的路径段，交叉或远离笔触的路径可能产生跳变。':'变换中心为源层可见像素的包围框中心。每张都从原始笔触采样，超出画布的部分会裁掉。';
    const box=preview.getBoundingClientRect(), dpr=window.devicePixelRatio||1;
    const w=Math.max(1,Math.round(box.width*dpr)),h=Math.max(1,Math.round(box.height*dpr));
    if(preview.width!==w || preview.height!==h){preview.width=w;preview.height=h;}
    const g=preview.getContext('2d')!, cg=candidate.getContext('2d')!;
    g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,w,h);
    cg.clearRect(0,0,candidate.width,candidate.height);
    let error=problem();
    if(!error) try {renderFrame(cg,(index-1)/(count-1));g.drawImage(candidate,0,0,w,h);} catch(e) {error=(e as Error).message;}
    el('[data-guide]').hidden=!mask;
    if(mask && checked('guides')){g.setTransform(w/frozen.width,0,0,h/frozen.height,0,0);showPath(g);}
    el('[data-error]').textContent=error;apply.disabled=Boolean(error);
  }
  function redraw() { if(!queued) queued=requestAnimationFrame(draw); }
  function release() {
    cancelAnimationFrame(queued);queued=0;drag=null;frozen=null;pixels=null;field=null;
    preview.width=preview.height=candidate.width=candidate.height=1;
  }
  const close=()=>{if(dialog.open) dialog.close();release();};
  function open() {
    if(!api.editable()) {api.message('请选择可见且未锁定的绘画层。');return;}
    const src=api.source();
    frameLimit=Math.min(64, api.maxFrames(), Math.floor(32*1024*1024/(src.width*src.height)));
    if(frameLimit<2){api.message('当前工程的帧数或像素预算不足以插入两张候选。');return;}
    const data=src.getContext('2d')!.getImageData(0,0,src.width,src.height);
    let left=src.width,right=-1,top=src.height,bottom=-1;
    for(let i=0;i<src.width*src.height;i++)if(data.data[i*4+3]){
      const x=i%src.width,y=Math.floor(i/src.width);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
    }
    if(right<left){api.message('当前层为空。请先画一笔，或选择已有笔触的绘画层。');return;}
    frozen=canvasOf(src.width,src.height);frozen.getContext('2d')!.putImageData(data,0,0);pixels=data;field=null;
    center={x:(left+right+1)/2,y:(top+bottom+1)/2};
    path.start={x:left,y:center.y};path.end={x:right+1,y:center.y};path.control={x:center.x,y:top};
    candidate.width=preview.width=src.width;candidate.height=preview.height=src.height;
    preview.style.setProperty('--va-aspect',String(src.width/src.height));
    input('count').max=String(frameLimit);input('count').value=String(Math.min(frameLimit,Math.max(2,num('count')||8)));
    el('[data-source]').textContent='源 · '+api.label();dialog.showModal();draw();
  }
  function point(event:PointerEvent) {
    const r=preview.getBoundingClientRect();
    return {x:Math.max(0,Math.min(frozen!.width,(event.clientX-r.left)*frozen!.width/r.width)),
      y:Math.max(0,Math.min(frozen!.height,(event.clientY-r.top)*frozen!.height/r.height))};
  }
  preview.onpointerdown=e=>{
    if(!isMask() || !checked('guides') || e.button!==0)return;
    const p=point(e),scale=preview.getBoundingClientRect().width/frozen!.width;
    let distance=18;
    for(const key of handles()){
      const d=Math.hypot(p.x-path[key].x,p.y-path[key].y)*scale;
      if(d<=distance){distance=d;drag=key;}
    }
    if(drag){preview.setPointerCapture(e.pointerId);e.preventDefault();}
  };
  preview.onpointermove=e=>{if(drag){path[drag]=point(e);field=null;redraw();}};
  preview.onlostpointercapture=()=>{drag=null;};
  preview.onpointercancel=()=>{drag=null;};
  dialog.oninput=e=>{if(e.target===input('shape'))field=null;redraw();};
  dialog.onkeydown=e=>{e.stopPropagation();};
  dialog.oncancel=()=>release();
  dialog.onclose=()=>{if(!dialog.open)release();};
  for(const b of dialog.querySelectorAll<HTMLButtonElement>('[data-close]'))b.onclick=close;
  launch.onclick=open;
  apply.onclick=()=>{
    if(!frozen||problem())return;
    try{
      const count=num('count'),frames:HTMLCanvasElement[]=[];
      for(let i=0;i<count;i++){
        const c=canvasOf(frozen.width,frozen.height);renderFrame(c.getContext('2d')!,i/(count-1));frames.push(c);
      }
      api.commit(frames);close();
    }catch(e){el('[data-error]').textContent=(e as Error).message;}
  };
  return {refresh(){launch.disabled=!api.editable()||api.maxFrames()<2;},cancel:close};
}
