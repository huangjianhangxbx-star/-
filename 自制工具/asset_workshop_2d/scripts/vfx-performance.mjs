import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {_electron as electron} from 'playwright';

const require=createRequire(import.meta.url);
const {PNG}=require('pngjs');
const {encodeProject}=require('../desktop/vfx-store.cjs');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const parent=path.join(root,'validation','vfx-performance');
await fs.mkdir(parent,{recursive:true});
const output=await fs.mkdtemp(path.join(parent,'run-'));
const projectFile=path.join(output,'performance-test-only.vfx.zip');
const result={scope:'真实 Electron 窗口，合成的独立像素层，测试 profile；关闭后台限流，用不抢焦点的实际窗口测量帧时序。时间为本机观测值。'};

function fixture(){
  const layers=Array.from({length:4},(_,i)=>({id:'layer'+i,name:'测试笔触 '+(i+1),opacity:1,locked:false,visible:true}));
  const frames=[],images={};
  for(let frame=0;frame<24;frame++){
    const cels={};
    for(let layer=0;layer<4;layer++){
      const png=new PNG({width:512,height:512});
      // Sparse, independently animated strokes like editable VFX cels.
      for(let x=16;x<460;x++){
        const y=80+layer*75+Math.round((24+layer*2)*Math.sin((x+frame*6)/(48+layer*4)));
        for(let dy=0;dy<8+layer;dy++){
          const offset=4*(512*(y+dy)+x);
          png.data[offset]=80+layer*50;png.data[offset+1]=110+frame*4;png.data[offset+2]=230;
          png.data[offset+3]=dy===0||dy===7+layer?96:216;
        }
      }
      const key='cel'+frame+'-'+layer;cels[layers[layer].id]=key;
      images[key]='data:image/png;base64,'+PNG.sync.write(png).toString('base64');
    }
    frames.push({id:'frame'+frame,cels,durationMs:null});
  }
  return {schema:'vfx-frame/1',id:'test-only-perf',name:'TEST ONLY · 性能验收',width:512,height:512,ppu:100,fps:12,loop:true,pivot:{x:256,y:256},reference:null,brush:null,layers,frames,images};
}
function summary(values){
  assert(values.length,'未记录到时序样本');
  const sorted=[...values].sort((a,b)=>a-b);
  const q=p=>Math.round(sorted[Math.min(sorted.length-1,Math.ceil(p*sorted.length)-1)]*10)/10;
  return {n:values.length,p50:q(.5),p95:q(.95),max:q(1)};
}

await fs.writeFile(projectFile,encodeProject(fixture()));
let app,page;
try{
  app=await electron.launch({executablePath:require('electron'),cwd:root,
    args:[root,'--test-hidden','--test-profile='+path.join(output,'profile'),'--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  page=await app.firstWindow();page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({dialog,BrowserWindow},file)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
    dialog.showMessageBox=async()=>({response:1});
    const win=BrowserWindow.getAllWindows()[0];win.webContents.setBackgroundThrottling(false);win.showInactive();
  },projectFile);
  const cdp=await page.context().newCDPSession(page);
  const memory=async()=>({
    rendererWorkingSetMiB:await app.evaluate(({app,BrowserWindow})=>{
      const pid=BrowserWindow.getAllWindows()[0].webContents.getOSProcessId();
      return Math.round(app.getAppMetrics().find(p=>p.pid===pid).memory.workingSetSize/1024);
    }),
    jsHeapUsedMiB:Math.round((await cdp.send('Runtime.getHeapUsage')).usedSize/1024/1024)
  });
  await page.locator('#vfx-flow').first().click();
  await page.waitForFunction(()=>document.querySelector('#vf-frames').children.length===1);
  result.beforeLoad=await memory();
  const started=performance.now();
  await page.locator('#vf-open').click();
  await page.waitForFunction(()=>document.querySelector('#vf-frames').children.length===24&&!document.querySelector('#vfx-workspace').inert);
  result.openMs=Math.round(performance.now()-started);
  assert.equal(await page.locator('#vf-layers button').count(),4);
  result.afterLoad=await memory();
  await page.evaluate(()=>{
    const surface=document.querySelector('.vfx-viewport');
    window.paintTimes={move:[],up:[]};
    for(const [event,key] of [['pointermove','move'],['pointerup','up']]){
      surface.addEventListener(event,e=>{
        if(key==='move'&&!e.buttons)return;
        const t=performance.now();queueMicrotask(()=>requestAnimationFrame(()=>window.paintTimes[key].push(performance.now()-t)));
      },{capture:true});
    }
  });
  await page.locator('[data-tool=brush]').click();
  await page.locator('#vfx-ink').scrollIntoViewIfNeeded();
  const box=await page.locator('#vfx-ink').boundingBox();
  for(let i=0;i<6;i++){
    const y=box.y+box.height*(.13+i*.07);
    await page.mouse.move(box.x+box.width*.12,y);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.82,y+8,{steps:12});await page.mouse.up();
  }
  const times=await page.evaluate(()=>window.paintTimes);
  assert.equal(await page.locator('#vf-undo').isEnabled(),true);
  result.drawing={label:'指针事件开始到下一次动画帧回调（含主线程处理和垂直同步等待），ms',pointerMove:summary(times.move),pointerUp:summary(times.up)};

  const switches=await page.evaluate(async()=>{
    const buttons=[...document.querySelectorAll('#vf-frames button')],times=[];
    for(const i of [3,17,11,8,23,0,15,5,21,1,13,0]){
      const t=performance.now();buttons[i].click();await new Promise(requestAnimationFrame);times.push(performance.now()-t);
      if(buttons[i].getAttribute('aria-current')!=='true')throw Error('切帧失败');
    }return times;
  });
  result.switchMs=summary(switches);
  const ticks=await page.evaluate(async()=>{
    const pos=document.querySelector('#vf-position'),btn=document.querySelector('#vf-play'),records=[];
    const observer=new MutationObserver(()=>records.push({t:performance.now(),i:parseInt(pos.textContent)-1}));
    observer.observe(pos,{childList:true,subtree:true,characterData:true});btn.click();
    await new Promise(resolve=>setTimeout(resolve,4250));observer.disconnect();btn.click();
    return records;
  });
  assert(ticks.length>16,'播放未推进');
  const skipped=ticks.slice(1).reduce((total,r,i)=>total+((r.i-ticks[i].i+24)%24+23)%24,0);
  result.playback={fps:12,label:'连续播放约 4.25 秒的帧号更新间隔，ms',intervalMs:summary(ticks.slice(1).map((r,i)=>r.t-ticks[i].t)),skipped};
  result.afterPlayback=await memory();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(760,640));
  await page.waitForTimeout(100);
  const small=await page.locator('.vfx-viewport').boundingBox();
  assert(small.width>=240&&small.height>=200,'最小窗口画布被挤出');
  result.minWindowViewport={width:small.width,height:small.height};
  await page.locator('#vf-locked').check();
  await page.locator('#vfx-ink').click({position:{x:40,y:40}});
  assert.match(await page.locator('#vf-status').textContent(),/解锁/);
  await page.locator('#vf-locked').uncheck();
  await page.locator('#vfx-ink').screenshot({path:path.join(output,'actual-canvas.png')});
  result.runtime=await app.evaluate(()=>({...process.versions,platform:process.platform,arch:process.arch}));
  result.hardware={cpu:os.cpus()[0].model,logicalCpu:os.cpus().length,memoryGiB:Math.round(os.totalmem()/1024**3),release:os.release()};
  assert.deepEqual(errors,[]);result.passed=true;
} catch(e) {
  result.passed=false;result.error=String(e);
  if(page){result.status=await page.locator('#vf-status').textContent({timeout:3000}).catch(()=>null);await page.screenshot({path:path.join(output,'error.png')}).catch(()=>{});}
  throw e;
} finally {
  await fs.writeFile(path.join(output,'performance.json'),JSON.stringify(result,null,2));
  console.log(output,JSON.stringify(result));
  if(app)await app.close();
}
