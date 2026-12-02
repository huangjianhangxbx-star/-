'use strict';
const path=require('node:path');
const {createVfxSession}=require('./vfx-session.cjs');
const {check}=require('./vfx-store.cjs');
const zipFilter=[{name:'特效序列帧工程',extensions:['zip']}];
async function registerVfxFiles({win,guarded,dialog,profile}){
  async function pickOpen(title,filters,properties=['openFile']){
    const result=await dialog.showOpenDialog(win,{title,filters,properties});
    return result.canceled?null:result.filePaths[0];
  }
  const files=await createVfxSession({
    directory:path.join(profile,'vfx-frame'),
    pickOpen:()=>pickOpen('打开特效序列帧工程',zipFilter),
    pickPng:()=>pickOpen('导入 PNG', [{name:'PNG 图像',extensions:['png']}]),
    pickDirectory:()=>pickOpen('选择导出父目录（将在其中新建素材文件夹）',[],['openDirectory','createDirectory']),
    pickSave:async name=>{
      const base=String(name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)||'特效序列帧';
      const result=await dialog.showSaveDialog(win,{title:'保存特效序列帧工程',defaultPath:base+'.vfx.zip',filters:zipFilter,showOverwriteConfirmation:false});
      return result.canceled?null:result.filePath;
    },
    confirmReplace:async file=>(await dialog.showMessageBox(win,{type:'question',buttons:['取消','替换'],defaultId:0,cancelId:0,message:'替换已有工程？',detail:file})).response===1
  });
  const handle=(name,fn)=>guarded('vfx:'+name,fn);
  let recoveryVisited=false;
  handle('restore',async()=>{const project=await files.restore();recoveryVisited=true;return project;});
  handle('changed',revision=>{files.changed(revision);recoveryVisited=true;});
  for(const name of ['open','save','status','reset','importPng','exportGame'])handle(name,files[name]);
  // Unchanged immutable images need not cross the renderer-to-main boundary on every draft.
  let checkpointImages=new Map();
  handle('checkpoint',async(project,ids,revision)=>{
    check(Array.isArray(ids)&&ids.length<=510&&project?.images&&typeof project.images==='object','草稿图像索引无效');
    const next=new Map(),full=Object.create(null);
    let encodedBytes=0;
    for(const id of ids){
      check(typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id)&&!next.has(id),'草稿图像编号无效');
      const data=Object.hasOwn(project.images,id)?project.images[id]:checkpointImages.get(id);
      check(typeof data==='string','草稿像素数据缺失');
      encodedBytes+=data.length;check(encodedBytes<=80*1024*1024,'草稿图像累计超过上限');
      next.set(id,data);full[id]=data;
    }
    await files.checkpoint({...project,images:full},revision);
    checkpointImages=next;
  });
  handle('decide',async()=>{
    const {response}=await dialog.showMessageBox(win,{type:'question',message:'保存当前特效工程的修改？',buttons:['保存','放弃修改','取消'],defaultId:0,cancelId:2,noLink:true});
    return ['save','discard','cancel'][response]||'cancel';
  });
  let allowClose=false, awaitingClose=false, closeListener=false;
  win.on('close',evt=>{
    if(allowClose||!recoveryVisited||!files.status().dirty||!closeListener||win.webContents.isCrashed())return;
    evt.preventDefault();
    if(!awaitingClose){awaitingClose=true;win.webContents.send('vfx:request-close');}
  });
  handle('listen-close',()=>{closeListener=true;});
  handle('close-finished',()=>{awaitingClose=false;});
  handle('close',async()=>{
    if(!awaitingClose)return;
    if(files.status().dirty)await files.discard();
    allowClose=true;setImmediate(()=>{if(!win.isDestroyed())win.close();});
  });
}
module.exports={registerVfxFiles};
