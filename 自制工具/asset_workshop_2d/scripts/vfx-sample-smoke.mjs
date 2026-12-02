import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';
import { PNG } from 'pngjs';
import { encodeProject } from '../desktop/vfx-store.cjs';

const root=process.cwd(), require=createRequire(import.meta.url);
const evidence=await fs.mkdtemp(path.join(root,'validation/vfx-assist-'));
const perfProject={schema:'vfx-frame/1',id:'benchmark',name:'性能检验',width:512,height:512,ppu:100,pivot:{x:256,y:256},
  fps:12,loop:true,reference:null,brush:null,layers:[],frames:[],images:{}};
for(let n=0;n<4;n++) perfProject.layers.push({id:'l'+n,name:'层 '+n,visible:true,locked:false,opacity:1});
for(let f=0;f<24;f++){
  const cels={};
  for(let l=0;l<4;l++){
    const id='im'+l+'_'+f, png=new PNG({width:512,height:512});cels['l'+l]=id;
    // A long curved stroke, with an independent pose for every cel.
    for(let x=24;x<477;x++){
      const cy=Math.round(320-100*Math.sin((x+f)*Math.PI/450)+l*9);
      for(let d=-7;d<=7;d++)png.data.set([255-l*40,120+l*40,64+f*3,217-Math.abs(d)*15],((cy+d)*512+x)*4);
    }
    perfProject.images[id]='data:image/png;base64,'+PNG.sync.write(png).toString('base64');
  }
  perfProject.frames.push({id:'f'+f,durationMs:null,cels});
}
const perfPath=path.join(evidence,'benchmark.vfx.zip');
await fs.writeFile(perfPath,encodeProject(perfProject));
const app=await electron.launch({executablePath:require('electron'),args:[root,'--test-hidden','--test-profile='+path.join(evidence,'profile')],cwd:root});
try{
  const page=await app.firstWindow(); page.setDefaultTimeout(8000);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.locator('.tile-navigation #vfx-flow').click();
  async function openProject(file,name) {
    await app.evaluate(({dialog},target)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[target]});
      dialog.showMessageBox=async()=>({response:1});
    },file);
    await page.locator('#vf-open').click();
    await page.waitForFunction(name=>document.querySelector('#vf-doc').textContent.includes(name)&&!document.querySelector('#vfx-workspace').inert,name);
  }
  const launched=[];
  for(const [id,name] of [['slash-tail','逐段消退'],['slash-fade','整体淡出'],['thrust-shards','延迟飞片']]){
    await openProject(path.join(root,'samples/vfx-test-only',id+'.vfx.zip'),name);
    const frames=page.locator('#vf-frames button');
    assert.equal(await frames.count(),9);
    await frames.nth(3).click();
    if(!await page.locator('#vfx-assist-open').isVisible()) await page.locator('#vf-assist-details summary').click();
    await page.locator('#vfx-assist-open').click();
    const preview=page.locator('#vfx-assist-preview');
    assert.equal(await preview.isVisible(),true);
    assert.ok((await preview.boundingBox()).width>=150,'路径预览需有足够宽度');
    await page.waitForFunction(()=>document.querySelector('dialog.vfx-assist[open]')?.getBoundingClientRect().height>100);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const screenshot=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await fs.writeFile(path.join(evidence,id+'-preview.png'),Buffer.from(screenshot,'base64'));
    await page.locator('.vfx-assist [data-close]').first().click();
    assert.equal(await frames.count(),9);
    launched.push(id);
  }
  await openProject(perfPath,'性能检验');
  const performanceReport=await page.evaluate(async()=>{
    const click=id=>document.getElementById(id).click();
    const duration=fn=>{const begin=performance.now();fn();return +(performance.now()-begin).toFixed(1);};
    const frameSwitchMs=duration(()=>document.querySelectorAll('#vf-frames button')[15].click());
    const openMs=duration(()=>click('vfx-assist-open'));
    const dialog=document.querySelector('.vfx-assist');
    const change=(name,value)=>{const field=dialog.querySelector('[name='+name+']');field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));};
    change('count',12);change('cursor',8);
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const t=performance.now();click('vfx-assist-apply');const applyMs=+(performance.now()-t).toFixed(1);
    return {frameSwitchMs,openMs,applyMs,frameCount:document.querySelectorAll('#vf-frames button').length,
      rendererHeapMiB:Math.round(performance.memory.usedJSHeapSize/1048576)};
  });
  assert.equal(performanceReport.frameCount,36);
  await page.locator('#vf-undo').click();assert.equal(await page.locator('#vf-frames button').count(),24);
  await page.locator('#vf-redo').click();assert.equal(await page.locator('#vf-frames button').count(),36);
  const errors2=errors.slice();assert.deepEqual(errors2,[]);
  console.log(JSON.stringify({launched,performanceReport,evidence}));
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({launched,performanceReport,errors},null,2));
}finally{await app.close();}
