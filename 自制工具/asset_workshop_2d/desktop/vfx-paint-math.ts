export type Point = {x:number; y:number};
export type Rect = Point & {width:number; height:number};
export const clamp = (v:number,min:number,max:number) => Math.max(min,Math.min(max,v));

export function selectionBounds(a:Point,b:Point,w:number,h:number):Rect {
  const x=clamp(Math.floor(Math.min(a.x,b.x)),0,w), y=clamp(Math.floor(Math.min(a.y,b.y)),0,h);
  return {x,y,width:Math.max(0,clamp(Math.floor(Math.max(a.x,b.x))+1,0,w)-x),
    height:Math.max(0,clamp(Math.floor(Math.max(a.y,b.y))+1,0,h)-y)};
}

export function sampleSegment(a:Point & {p:number},b:Point & {p:number},step:number,remaining:number,
                              dab:(x:number,y:number,pressure:number)=>void):number {
  const dx=b.x-a.x,dy=b.y-a.y,distance=Math.hypot(dx,dy);
  let travel=remaining;
  for (; travel<=distance && distance>0; travel+=Math.max(0.25,step)) {
    const t=travel/distance;
    dab(a.x+t*dx,a.y+t*dy,a.p+t*(b.p-a.p));
  }
  return travel-distance;
}

// Mark on enqueue so each pixel occupies the fixed-size queue at most once.
export function fillRegion(pixels:Uint8ClampedArray,w:number,h:number,p:Point,color:number[],tolerance:number,
                           bounds:Rect={x:0,y:0,width:w,height:h}):boolean {
  const x=Math.floor(p.x),y=Math.floor(p.y),right=bounds.x+bounds.width,bottom=bounds.y+bounds.height;
  if(x<bounds.x||x>=right||y<bounds.y||y>=bottom) return false;
  const start=y*w+x,target=pixels.slice(start*4,start*4+4);
  const queue=new Int32Array(bounds.width*bounds.height),seen=new Uint8Array(w*h);
  let tail=1,changed=false;queue[0]=start;seen[start]=1;
  function enqueue(index:number){
    if(seen[index])return;
    seen[index]=1;
    const off=index*4;
    if(Math.abs(pixels[off+3]-target[3])>tolerance)return;
    if(pixels[off+3]||target[3]){
      for(let c=0;c<3;c++)if(Math.abs(pixels[off+c]-target[c])>tolerance)return;
    }
    queue[tail++]=index;
  }
  for(let head=0;head<tail;head++){
    const index=queue[head],px=index%w,py=Math.floor(index/w);
    for(let c=0;c<4;c++){
      if(pixels[4*index+c]!==color[c])changed=true;
      pixels[4*index+c]=color[c];
    }
    if(px>bounds.x)enqueue(index-1);
    if(px+1<right)enqueue(index+1);
    if(py>bounds.y)enqueue(index-w);
    if(py+1<bottom)enqueue(index+w);
  }
  return changed;
}
