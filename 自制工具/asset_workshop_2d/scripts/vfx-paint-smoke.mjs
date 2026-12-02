import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright';

const require=createRequire(import.meta.url),{PNG}=require('pngjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dir=path.join(root,'validation','vfx-paint');
await fs.mkdir(dir,{recursive:true});
const run=await fs.mkdtemp(path.join(dir,'native-'));
let app,page;
const checks=[],errors=[];
try{
  app=await electron.launch({executablePath:require('electron'),cwd:root,
    args:[root,'--test-hidden','--test-profile='+path.join(run,'profile')]});
  page=await app.firstWindow();page.setDefaultTimeout(10000);
  page.on('pageerror',err=>errors.push(err.message));
  await app.evaluate(({dialog,BrowserWindow})=>{
    dialog.showMessageBox=async()=>({response:1});
    const win=BrowserWindow.getAllWindows()[0];
    win.setSize(1200,880);win.webContents.setBackgroundThrottling(false);win.showInactive();
  });
  await page.locator('.tile-navigation #vfx-flow').click();
  await page.waitForFunction(()=>document.querySelector('#vf-frames').children.length===1&&!document.querySelector('#vfx-workspace').inert);
  const tool=k=>page.locator('[data-tool="'+k+'"]').click(),btn=k=>page.locator('button[data-vp="'+k+'"]').click();
  const setting=(k,value)=>page.locator('[data-vp="'+k+'"]').fill(String(value));
  const canvas=page.locator('#vfx-ink');
  const ready=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const sample=async(x,y)=>{await ready();return canvas.evaluate((el,[x,y])=>Array.from(el.getContext('2d').getImageData(x,y,1,1).data),[x,y]);};
  async function drag(x,y,xx,yy,steps=5){
    await canvas.scrollIntoViewIfNeeded();
    const box=await canvas.boundingBox();
    const screen=(x,y)=>[box.x+box.width*x/512,box.y+box.height*y/512];
    await page.mouse.move(...screen(x,y));await page.mouse.down();await page.mouse.move(...screen(xx,yy),{steps});await page.mouse.up();await ready();
  }
  await tool('brush');await setting('color','#328fdb');await setting('hardness',100);await setting('diameter',24);await setting('alpha',50);
  await drag(45,80,370,80);const rgba=await sample(90,80);
  assert(rgba[3]>=126&&rgba[3]<=129,'半透明笔画不应因重叠采样变实');
  for(const x of [120,160,200,240,280,320,355])assert.equal((await sample(x,80))[3],rgba[3]);
  checks.push('真实鼠标快速拖画，连续不透明度');
  await page.keyboard.press('e');assert.equal(await page.locator('[data-tool=eraser]').getAttribute('aria-pressed'),'true');
  await setting('alpha',100);await drag(90,80,110,80);assert.equal((await sample(100,80))[3],0);
  await page.keyboard.press('Control+z');assert.equal((await sample(100,80))[3],rgba[3]);
  await page.keyboard.press('Control+y');assert.equal((await sample(100,80))[3],0);
  checks.push('键盘选橡皮，擦除 Alpha、撤销和重做');
  await tool('curve');await drag(60,190,420,190);await drag(240,190,240,400);
  assert((await sample(240,295))[3]>200);await btn('discard');assert.equal((await sample(240,295))[3],0);
  await drag(60,190,420,190);await drag(240,190,240,400);await page.keyboard.press('Enter');
  assert((await sample(240,295))[3]>200);assert.equal((await sample(240,190))[3],0);
  checks.push('贝塞尔控制点拖动、取消预览、确认');
  await tool('select');await drag(190,268,282,330);await tool('transform');await setting('px',340);await btn('apply');
  assert.equal((await sample(240,295))[3],0);assert((await sample(344,295))[3]>170);
  await btn('deselect');checks.push('矩形选区移动后原区变空、目标区实绘');
  const raw=new PNG({width:24,height:12});for(let y=0;y<12;y++)for(let x=0;x<12;x++){
    const off=4*(y*24+x);raw.data.set([239,53,181,255],off);
  }
  const png=PNG.sync.write(raw),file={name:'test-stamp.png',mimeType:'image/png',buffer:png};
  const pick=async(button)=>{const [choice]=await Promise.all([page.waitForEvent('filechooser'),btn(button)]);await choice.setFiles(file);};
  await tool('brush');await pick('loadBrush');await page.waitForFunction(()=>document.querySelector('[data-vp=tip]').value==='tint'&&!document.querySelector('#vfx-workspace').inert);
  await page.locator('[data-vp=tip]').selectOption('stamp');await setting('spacing',100);await drag(320,405,320,405);
  assert.deepEqual(await sample(313,405),[239,53,181,255]);assert.equal((await sample(327,405))[3],0);
  checks.push('PNG 原色印章保留颜色和透明部位');
  await pick('loadLayer');await page.waitForFunction(()=>!document.querySelector('[data-vp=poseProps]').hidden);
  await setting('px',80);await setting('py',450);await setting('sx',200);await btn('apply');
  await page.waitForFunction(()=>document.querySelector('#vf-layers').children.length===2&&!document.querySelector('#vfx-workspace').inert);
  assert.deepEqual(await sample(66,450),[239,53,181,255]);assert.equal((await sample(95,450))[3],0);
  checks.push('导入透明 PNG，设置位置和缩放，在独立层确认');
  await page.locator('#vf-locked').check();await tool('brush');await drag(125,420,220,420);assert.equal((await sample(150,420))[3],0);
  assert.match(await page.locator('#vf-status').textContent(),/解锁/);await page.locator('#vf-locked').uncheck();
  await tool('fill');await drag(130,430,130,430);assert.equal((await sample(150,430))[3],255);
  assert.deepEqual(await sample(66,450),[239,53,181,255]);checks.push('锁层拒绝绘画、解锁后相邻填充');
  await tool('pick');await drag(66,450,66,450);assert.equal(await page.locator('[data-vp=color]').inputValue(),'#ef35b5');
  await page.locator('#vf-layer-name').focus();await page.keyboard.press('e');assert.equal(await page.locator('[data-tool=pick]').getAttribute('aria-pressed'),'true');
  checks.push('当前层取色；名称输入保留字母快捷键');
  await page.locator('.tile-navigation #ordinary-flow').click();await page.keyboard.press('b');
  assert.equal(await page.locator('[data-tool=brush]').getAttribute('aria-pressed'),'false');
  assert.deepEqual(errors,[]);checks.push('离开工作区停止绘画快捷键');
} catch(err) {
  errors.push(String(err));if(page)await page.screenshot({path:path.join(run,'failure.png')}).catch(()=>{});throw err;
} finally {
  await fs.writeFile(path.join(run,'results.json'),JSON.stringify({checks,errors},null,2));console.log(run,checks,errors);
  if(app)await app.close();
}
