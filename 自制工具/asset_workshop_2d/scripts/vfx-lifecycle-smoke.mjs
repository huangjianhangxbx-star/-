import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {_electron as electron} from 'playwright';
const require=createRequire(import.meta.url);
const root=process.cwd();
await fs.mkdir(path.join(root,'validation/vfx-frame'),{recursive:true});
const evidence=await fs.mkdtemp(path.join(root,'validation/vfx-frame/close-'));
const profile=path.join(evidence,'profile'),saved=path.join(evidence,'named-project.zip'),checks=[];
let app,page;
async function start(){
  app=await electron.launch({executablePath:require('electron'),args:[root,'--test-hidden','--test-profile='+profile],cwd:root});
  page=await app.firstWindow();page.setDefaultTimeout(8000);
  await page.waitForFunction(()=>document.querySelector('#vfx-flow')&&window.vfxFiles&&document.readyState==='complete');
}
async function choose(response,canceled=false){
  await app.evaluate(({dialog},{response,canceled,saved})=>{
    dialog.showMessageBox=async()=>{globalThis.vfxPromptCount=(globalThis.vfxPromptCount||0)+1;return {response};};
    dialog.showSaveDialog=async()=>({canceled,filePath:canceled?undefined:saved});
  },{response,canceled,saved});
}
async function nativeClose(expectExit){
  const prior=expectExit?0:await app.evaluate(()=>globalThis.vfxPromptCount||0);
  const exited=expectExit?app.waitForEvent('close',{timeout:8000}):null;
  await app.evaluate(({BrowserWindow})=>{setImmediate(()=>BrowserWindow.getAllWindows()[0].close());});
  if(exited){await exited;app=null;}
  else {await eventually(async()=>(await app.evaluate(()=>globalThis.vfxPromptCount||0))>prior);await eventually(async()=>!await page.locator('#vfx-workspace').evaluate(x=>x.inert));}
}
async function eventually(check){const deadline=Date.now()+8000;while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('等待磁盘状态超时');}
async function edit(){
  await page.locator('#vf-add-frame').click();
  await eventually(()=>page.evaluate(async()=>(await window.vfxFiles.status()).dirty));
}
async function enter(){await page.locator('.tile-navigation #vfx-flow').click();await page.locator('#vf-add-frame').waitFor();}
async function readProject(){return page.evaluate(()=>window.vfxFiles.restore());}
try{
  await start();await enter();await edit();
  await choose(2);await nativeClose(false);
  assert.equal(await page.evaluate(()=>window.vfxFiles.status().then(x=>x.dirty)),true);
  assert.equal(await app.evaluate(()=>globalThis.vfxPromptCount),1);checks.push('脏工程关闭 → 取消，保留窗口与编辑');
  await choose(0,true);await nativeClose(false);
  assert.equal(await app.evaluate(()=>globalThis.vfxPromptCount),2);
  assert.equal(await page.evaluate(()=>window.vfxFiles.status().then(x=>x.dirty)),true);checks.push('关闭 → 保存 → 取消文件对话框');
  await choose(0);await nativeClose(true);assert.ok((await fs.stat(saved)).size>0);
  await start();await enter();assert.equal((await readProject()).frames.length,2);checks.push('关闭时保存，重启恢复命名工程');
  await edit();
  await eventually(async()=>JSON.parse(await fs.readFile(path.join(profile,'vfx-frame/current.json'),'utf8')).draft);
  await choose(2);const beforePrompt=await app.evaluate(()=>globalThis.vfxPromptCount||0);await page.locator('#vf-new').click();await page.locator('#vf-new-dialog button[value="ok"]').click();
  await eventually(async()=>!await page.locator('#vfx-workspace').evaluate(x=>x.inert));
  await eventually(async()=>(await app.evaluate(()=>globalThis.vfxPromptCount||0))>beforePrompt);
  assert.equal((await readProject()).frames.length,3);checks.push('新建 → 取消替换脏工程');
  await choose(1);
  const bad=path.join(evidence,'damaged.vfx.zip');await fs.writeFile(bad,'truncated');
  await app.evaluate(({dialog},f)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[f]});},bad);
  await page.locator('#vf-open').click();
  await page.waitForFunction(()=>document.querySelector('#vf-status').dataset.error==='true'&&!document.querySelector('#vfx-workspace').inert);
  assert.equal((await readProject()).frames.length,3);assert.equal((await page.evaluate(()=>window.vfxFiles.status())).dirty,true);
  await app.evaluate(({dialog})=>{dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]});});
  await page.locator('#vf-open').click();
  await eventually(async()=>!await page.locator('#vfx-workspace').evaluate(x=>x.inert));
  assert.equal((await readProject()).frames.length,3);checks.push('打开损坏文件和取消打开均保留脏稿');
  // Simulate an abnormal exit with a completed draft, without touching any working profile.
  const dropped=app.waitForEvent('close');await app.evaluate(({app})=>{setImmediate(()=>app.exit(0));});await dropped;app=null;
  await start();await nativeClose(true); // Artist only visited the ordinary workshop; keep the unopened draft.
  await start();await enter();assert.equal((await readProject()).frames.length,3);checks.push('恢复草稿前在旧页直接退出，草稿保留');
  await choose(1);await nativeClose(true);
  await start();await enter();assert.equal((await readProject()).frames.length,2);checks.push('明确放弃退出，重启仍恢复上次手动保存的版本');
  await nativeClose(true);
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({checks},null,2));console.log({evidence,checks});
}finally{if(app)await app.evaluate(({app})=>app.exit(0)).catch(()=>{});}
