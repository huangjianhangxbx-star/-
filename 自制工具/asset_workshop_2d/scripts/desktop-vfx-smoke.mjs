import {_electron} from 'playwright';
import {createRequire} from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {PNG} from 'pngjs';
const require=createRequire(import.meta.url),root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=await fs.mkdtemp(path.join(root,'validation','vfx-window-')),profile=path.join(out,'profile');
const projectPath=path.join(out,'interaction.vfx.zip');
const reference=path.join(root,'tests/fixtures/content-01.png'),brush=path.join(root,'tests/fixtures/style-01.png');
let app,page;const errors=[];
async function boot(){
 app=await _electron.launch({executablePath:require('electron'),args:[root,'--test-hidden','--test-profile='+profile],cwd:root});
 page=await app.firstWindow();page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
 await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];w.setContentSize(1360,950);w.webContents.setBackgroundThrottling(false);});
 await page.locator('#vfx-flow').click();await page.waitForFunction(()=>!document.querySelector('#vfx-workspace').inert);
}
const click=id=>page.locator('#'+id).click(), tool=name=>page.locator('[data-tool="'+name+'"]').click();
async function frames(n){await page.waitForFunction(n=>document.querySelectorAll('#vf-frames button').length===n,n);}
async function pick(open,save){await app.evaluate(({dialog},args)=>{
 dialog.showOpenDialog=async()=>({canceled:!args.open,filePaths:args.open?[args.open]:[]});
 dialog.showSaveDialog=async()=>({canceled:!args.save,filePath:args.save});
}, {open,save});}
async function draw(points){
 const ink=page.locator('#vfx-ink');await ink.scrollIntoViewIfNeeded();const r=await ink.boundingBox();
 for(let i=0;i<points.length;i++){const [x,y]=points[i];await page.mouse.move(r.x+x*r.width,r.y+y*r.height,{steps:i?6:1});if(!i)await page.mouse.down();}await page.mouse.up();
}
const details=text=>page.locator('#vfx-workspace details').filter({has:page.locator('summary',{hasText:text})}).locator('summary').first();
const waitMessage=txt=>page.waitForFunction(txt=>document.querySelector('#vf-status').textContent.includes(txt),txt);
try{
 await boot();await frames(1);await click('vf-new');await page.locator('#vf-preset').selectOption('256');
 await page.locator('#vf-name').fill('TEST ONLY · 手绘窗口验收');await page.locator('#vf-new-dialog button[value=ok]').click();await waitMessage('新工程已创建');
 await (await details('参考图与挂点')).click();await pick(reference,null);await click('vf-ref');await page.waitForFunction(()=>!document.querySelector('#vf-ref-x').disabled);
 await (await details('参考图与挂点')).click();
 await page.locator('#vfx-brush-file').setInputFiles(brush);await page.waitForFunction(()=>!/圆笔/.test(document.querySelector('[data-vp=tip]').selectedOptions[0].textContent));
 await page.locator('[data-vp=tip]').selectOption('round');await page.locator('[data-vp=diameter]').fill('18');
 await draw([[.18,.66],[.32,.62],[.47,.52],[.61,.38],[.72,.22]]);
 await click('vf-add-layer');await page.locator('[data-vp=color]').fill('#ffefd6');await page.locator('[data-vp=diameter]').fill('5');await draw([[.18,.64],[.32,.60],[.47,.50],[.61,.36],[.72,.20]]);
 await click('vf-copy-frame');await frames(2);
 await tool('transform');await page.locator('[data-vp=angle]').fill('12');await page.locator('[data-vp=angle]').dispatchEvent('input');await page.locator('[data-vp=apply]').click();
 await tool('eraser');await draw([[.30,.59],[.32,.60]]);await tool('brush');
 await page.locator('#vf-duration').fill('180');await page.locator('#vf-duration').press('Tab');
 await (await details('洋葱皮')).click();await page.locator('#vf-onion').check();await (await details('洋葱皮')).click();
 await page.screenshot({path:path.join(out,'draw.png')});
 await (await details('生成展开')).click();await click('vfx-assist-open');await page.locator('dialog[open] [name=count]').fill('8');await page.locator('dialog[open] [name=tail]').check();
 await page.screenshot({path:path.join(out,'assist.png')});await click('vfx-assist-apply');await frames(10);
 await click('vf-first');await click('vf-play');await page.waitForFunction(()=>!document.querySelector('#vf-position').textContent.startsWith('1 /'));await click('vf-play');
 const before=await page.locator('#vf-frames canvas').evaluateAll(cs=>cs.map(c=>c.toDataURL()));
 await pick(null,projectPath);await click('vf-save');await waitMessage('工程已保存');await app.close();app=null;
 await boot();await frames(10);assert.deepEqual(await page.locator('#vf-frames canvas').evaluateAll(cs=>cs.map(c=>c.toDataURL())),before);
 await pick(null, null);await click('vf-open');await frames(10);await pick(projectPath,null);await click('vf-open');await waitMessage('已打开');
 await click('vf-export');await page.locator('#vf-cols').fill('4');await page.screenshot({path:path.join(out,'export.png')});await pick(out,null);await page.locator('#vf-export-dialog button[value=ok]').click();await waitMessage('素材已导出');
 const dir=path.join(out,'slash'),manifest=JSON.parse(await fs.readFile(path.join(dir,'manifest.json'),'utf8')),atlas=PNG.sync.read(await fs.readFile(path.join(dir,manifest.atlas.file)));
 assert.equal(manifest.frames.length,10);assert.equal(manifest.frames[1].durationMs,180);
 let marked=0;for(const f of manifest.frames){const png=PNG.sync.read(await fs.readFile(path.join(dir,f.file)));assert.equal(png.width,256);assert.equal(png.height,256);
  for(let y=0;y<256;y++){const offset=((f.rect.y+y)*atlas.width+f.rect.x)*4;assert.ok(atlas.data.subarray(offset,offset+1024).equals(png.data.subarray(y*1024,(y+1)*1024)));}
  if(png.data.some((n,i)=>i%4===3&&n>0))marked++;
  assert.equal(png.data[3],0);
 }assert.ok(marked>=2);
 await click('dualgrid-flow');assert.ok(await page.locator('#dualgrid-workspace').isVisible());await click('ordinary-flow');assert.ok(await page.locator('#mode-select').isVisible());
 await click('vfx-flow');await frames(10);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({out,frames:10,marked,dimensions:[atlas.width,atlas.height],errors}));
}catch(err){console.error('Window smoke failed',err,errors);if(page)console.error(await page.locator('#vf-status').textContent().catch(()=>''));throw err;}finally{if(app){await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1})});await app.evaluate(({app})=>app.exit(0)).catch(()=>{});}}

