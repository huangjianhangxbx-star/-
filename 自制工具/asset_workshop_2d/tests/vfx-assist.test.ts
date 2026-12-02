import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectPath, maskFrame, tween, type MaskOptions } from '../desktop/vfx-assist-core.ts';

const strip = Uint8ClampedArray.from(Array.from({length:8}, (_,i)=>[i+10,20,30,200]).flat());
const path = {start:{x:0,y:0.5},end:{x:8,y:0.5}};
const base:MaskOptions = {reveal:false,fade:false,tail:false,reverse:false,feather:0,
  revealTime:[0,1],fadeTime:[0,1],tailTime:[0,1],easing:'linear'};
const alpha = (rgba:Uint8ClampedArray) => Array.from(rgba.filter((_,i)=>i%4===3));

test('整体淡出同时变淡，逐段消退留在原像素',()=>{
  const field=projectPath(8,1,path,strip);
  const fade=maskFrame(strip,field,0.5,{...base,fade:true});
  const tail=maskFrame(strip,field,0.5,{...base,tail:true});
  assert.deepEqual(alpha(fade),Array(8).fill(100));
  assert.deepEqual(alpha(tail),[0,0,0,0,200,200,200,200]);
  assert.deepEqual(tail.slice(16),strip.slice(16));
  assert.equal(strip[3],200);
});
test('展开反向、重叠消退和完全透明终点',()=>{
  const field=projectPath(8,1,path,strip);
  assert.deepEqual(alpha(maskFrame(strip,field,0.5,{...base,reveal:true,reverse:true})),[0,0,0,0,200,200,200,200]);
  const opt:MaskOptions={...base,reveal:true,tail:true,revealTime:[0,1],tailTime:[0.25,1],feather:0.12};
  const middle=alpha(maskFrame(strip,field,0.5,opt));
  assert.equal(middle[0],0);assert.equal(middle[7],0);assert.ok(middle.some(x=>x>0));
  assert.ok(alpha(maskFrame(strip,field,1,opt)).every(x=>x===0));
  assert.deepEqual(alpha(maskFrame(strip,field,1,{...base,reveal:true,feather:0.12})),alpha(strip));
});
test('二次曲线按弧长投影，折返弧可区分上下两支',()=>{
  const field=projectPath(9,9,{start:{x:1,y:0},control:{x:15,y:4},end:{x:1,y:8}});
  assert.ok(field[1] < .12);assert.ok(field[8*9+1]>.88);
  assert.ok(Math.abs(field[4*9+7]-.5)<.1);
});
test('变形关键值缓动保持首尾精确',()=>{
  assert.equal(tween(10,50,0,'smooth'),10);
  assert.equal(tween(10,50,1,'smooth'),50);
  assert.ok(tween(10,50,.25,'smooth')<20);
});
