export interface Point { x:number; y:number }
export interface StrokePath { start:Point; control?:Point; end:Point }
export type Easing = 'linear' | 'smooth' | 'in' | 'out';
type Window = [number,number];
export interface MaskOptions {
  reveal:boolean; tail:boolean; fade:boolean; reverse:boolean; feather:number;
  revealTime:Window; tailTime:Window; fadeTime:Window; easing:Easing;
}

const clamp = (value:number) => Math.max(0, Math.min(1, value));
export function tween(start:number, end:number, progress:number, easing:Easing):number {
  let t = clamp(progress);
  if (easing === 'smooth') t = t*t*(3-2*t);
  if (easing === 'in') t *= t;
  if (easing === 'out') t = 1-(1-t)*(1-t);
  return start+(end-start)*t;
}

// Closest point on a sampled quadratic, with each segment weighted by its length.
export function projectPath(width:number,height:number,path:StrokePath,pixels?:Uint8ClampedArray) {
  const {start, control, end} = path;
  const steps = control ? 48 : 1;
  const segments = [];
  let a = start, total = 0;
  for (let i=1; i<=steps; i++) {
    const t=i/steps, u=1-t;
    const b = control ? {
      x:u*u*start.x + 2*u*t*control.x + t*t*end.x,
      y:u*u*start.y + 2*u*t*control.y + t*t*end.y
    } : end;
    const dx=b.x-a.x, dy=b.y-a.y, length=Math.hypot(dx,dy);
    if (length>0) segments.push({x:a.x,y:a.y,dx,dy,length,inv:1/(length*length),offset:total});
    total+=length;
    a=b;
  }
  if (total<0.5) throw new Error('请拉开路径起点和终点。');
  const result = new Float32Array(width*height);
  for (let i=0;i<result.length;i++) {
    if (pixels && !pixels[i*4+3]) continue;
    const x=(i%width)+0.5, y=Math.floor(i/width)+0.5;
    let best=Infinity, along=0;
    for (const segment of segments) {
      const rx=x-segment.x, ry=y-segment.y;
      const t=clamp((rx*segment.dx+ry*segment.dy)*segment.inv);
      const sx=rx-t*segment.dx, sy=ry-t*segment.dy;
      const dist=sx*sx+sy*sy;
      if (dist<best) { best=dist; along=segment.offset+t*segment.length; }
    }
    result[i]=along/total;
  }
  return result;
}

function windowProgress(t:number,[start,end]:Window) {
  return end<=start ? Number(t>=end) : clamp((t-start)/(end-start));
}

function leadingMask(position:number,progress:number,feather:number) {
  if (progress<=0) return 0;
  if (progress>=1) return 1;
  return feather>0 ? clamp((progress-position)/feather+0.5) : Number(position<=progress);
}

export function maskFrame(source:Uint8ClampedArray, field:Float32Array, time:number, opts:MaskOptions) {
  const result=new Uint8ClampedArray(source);
  const front=windowProgress(time,opts.revealTime), back=windowProgress(time,opts.tailTime);
  const fade=opts.fade ? tween(1,0,windowProgress(time,opts.fadeTime),opts.easing) : 1;
  for (let i=0;i<field.length;i++) {
    const a=i*4+3;
    if (!source[a]) continue;
    const position=opts.reverse ? 1-field[i] : field[i];
    const revealed=opts.reveal ? leadingMask(position,front,opts.feather) : 1;
    const remaining=opts.tail ? 1-leadingMask(position,back,opts.feather) : 1;
    result[a]=source[a]*revealed*remaining*fade;
  }
  return result;
}
