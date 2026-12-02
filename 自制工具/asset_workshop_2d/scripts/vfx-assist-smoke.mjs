import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('..',import.meta.url));
const fixture=await build({stdin:{contents:`
  import {mountAssist} from './desktop/vfx-assist.ts';
  const source=document.createElement('canvas');source.width=32;source.height=16;
  const ctx=source.getContext('2d');ctx.fillStyle='rgba(15,255,60,.8)';ctx.fillRect(2,7,28,2);
  window.batches=[]; window.fixture=mountAssist(document.querySelector('#test'),{
    source:()=>source,label:()=>'第 3 帧 · 亮刃',editable:()=>true,maxFrames:()=>20,
    commit:frames=>window.batches.push(frames),message:text=>{throw Error(text)}
  });
`,resolveDir:root,loader:'ts'},bundle:true,write:false});
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1100,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<div id="test"></div>');
  await page.addStyleTag({path:fileURLToPath(new URL('../desktop/vfx-assist.css',import.meta.url))});
  await page.addScriptTag({content:fixture.outputFiles[0].text});
  const open=page.locator('#vfx-assist-open'),confirm=page.locator('#vfx-assist-apply');
  const dialog=page.locator('dialog.vfx-assist');
  await open.click();
  // Grab the path start in document coordinates and verify the actual preview changes.
  const preview=dialog.locator('#vfx-assist-preview'),box=await preview.boundingBox();
  const before=await preview.evaluate(c=>c.toDataURL());
  await page.mouse.move(box.x+box.width*2/32,box.y+box.height/2);
  await page.mouse.down();await page.mouse.move(box.x+box.width*.35,box.y+box.height*.7,{steps:4});await page.mouse.up();
  await page.waitForFunction(original=>document.querySelector('#vfx-assist-preview').toDataURL()!==original,before);
  await dialog.getByRole('button',{name:'取消'}).click();
  assert.equal(await page.evaluate(()=>window.batches.length),0);
  await open.click();await dialog.locator('[name=shape]').selectOption('line');
  await dialog.locator('[name=reveal]').uncheck();
  await dialog.locator('[name=tailFrom]').fill('0');
  await dialog.locator('[name=count]').fill('5');
  await confirm.click();
  const tail=await page.evaluate(()=>{
    const frame=window.batches[0][2], px=frame.getContext('2d');
    return {left:px.getImageData(3,7,1,1).data[3], right:px.getImageData(28,7,1,1).data[3],end:window.batches[0][4].getContext('2d').getImageData(28,7,1,1).data[3]};
  });
  assert.deepEqual(tail,{left:0,right:204,end:0});
  await open.click();
  await dialog.locator('[name=mode]').selectOption('transform');
  await dialog.locator('[name=sxFrom]').fill('100');await dialog.locator('[name=sxTo]').fill('100');
  await dialog.locator('[name=dxTo]').fill('2');await dialog.locator('[name=opacityTo]').fill('50');
  await confirm.click();
  const moved=await page.evaluate(()=>{
    const strip=window.batches[1][4].getContext('2d').getImageData(0,7,32,1).data;
    return [strip[2*4+3],strip[4*4+3],strip[31*4+3]];
  });
  assert.deepEqual(moved,[0,102,102]);assert.deepEqual(errors,[]);
  console.log('PASS · 取消无记录；按路径消退端点/残留像素；源图采样、变形位置和透明度');
}finally{await browser.close();}
