import assert from 'node:assert/strict';
import test from 'node:test';
import { fillRegion, selectionBounds, sampleSegment } from '../desktop/vfx-paint-math.ts';

test('填充只改连通且与起点接近的像素，半透明色保留', () => {
  const pixels=new Uint8ClampedArray([12,12,12,255, 13,13,13,255, 99,99,99,255, 12,12,12,255]);
  assert.equal(fillRegion(pixels,4,1,{x:0,y:0},[8,10,12,128],2),true);
  assert.deepEqual([...pixels],[8,10,12,128,8,10,12,128,99,99,99,255,12,12,12,255]);
});
test('完全透明区域忽略不可见 RGB，填充尊重矩形选区', () => {
  const pixels=new Uint8ClampedArray([255,0,0,0, 0,0,0,0, 255,0,0,0]);
  fillRegion(pixels,3,1,{x:1,y:0},[5,5,5,255],0,{x:0,y:0,width:2,height:1});
  assert.deepEqual([...pixels],[5,5,5,255,5,5,5,255,255,0,0,0]);
});
test('反向拖动选框保留末端并限制在画布内', () => {
  assert.deepEqual(selectionBounds({x:12.5,y:7.3},{x:-4,y:3.9},10,6),{x:0,y:3,width:10,height:3});
});
test('间距跨 move 事件延续，压力按路径线性变化', () => {
  const samples:number[][]=[];
  const push=(x:number,y:number,p:number)=>samples.push([x,y,p]);
  const rest=sampleSegment({x:0,y:0,p:0},{x:3,y:0,p:0.3},5,5,push);
  sampleSegment({x:3,y:0,p:0.3},{x:10,y:0,p:1},5,rest,push);
  assert.deepEqual(samples.map(s=>s.map(v=>+v.toFixed(3))),[[5,0,0.5],[10,0,1]]);
});
