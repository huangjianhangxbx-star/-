'use strict';
const {Worker}=require('node:worker_threads');
const path=require('node:path');
const fs=require('node:fs/promises');
const {sha}=require('../workflow/store.cjs');
const {atomicWrite,readBounded,check}=require('./vfx-store.cjs');
function run(op,...args){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(path.join(__dirname,'vfx-worker.cjs'),{workerData:{op,args}});
    worker.once('error',reject);
    worker.once('exit',code=>{if(code!==0)reject(Error('特效文件处理未完成'));});
    worker.once('message',r=>r.error?reject(Error(r.error)):resolve(r.value));
  });
}
const blank=()=>({schema:'vfx-recovery/1',saved:null,draft:null,path:null,projectId:null});
const isHash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
async function optionalStat(file){try{return await fs.lstat(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function createVfxSession({directory,pickSave,pickOpen,pickPng,pickDirectory,confirmReplace}){
  const metadataPath=path.join(directory,'current.json');
  await fs.mkdir(directory,{recursive:true});const stat=await fs.lstat(directory);
  check(stat.isDirectory()&&!stat.isSymbolicLink(),'特效草稿目录无效');
  let state=blank(),recoveryError=null;
  if(await optionalStat(metadataPath))try{
    const raw=JSON.parse((await readBounded(metadataPath,65536)).toString('utf8'));
    check(raw?.schema==='vfx-recovery/1'&&[raw.saved,raw.draft].every(h=>h===null||isHash(h))&&
      (raw.path===null||typeof raw.path==='string'&&path.isAbsolute(raw.path)),'特效草稿索引无效');
    state=raw;
  }catch(e){recoveryError=e;}
  let dirty=Boolean(state.draft),revision=0,lastCheckpoint=-1,queue=Promise.resolve();
  function serial(fn){
    const task=queue.then(fn);queue=task.catch(()=>{});return task;
  }
  const snapshot=hash=>path.join(directory,hash+'.zip');
  async function remember(bytes){
    const hash=sha(bytes),file=snapshot(hash);
    if(await optionalStat(file))check(sha(await readBounded(file))===hash,'特效草稿存储损坏');
    else await atomicWrite(file,bytes);
    return hash;
  }
  async function publish(next){
    const old=state;
    await atomicWrite(metadataPath,Buffer.from(JSON.stringify(next)),null,true);
    state=next;recoveryError=null;
    for(const hash of new Set([old.saved,old.draft])){
      if(hash&&hash!==next.saved&&hash!==next.draft)await fs.unlink(snapshot(hash)).catch(()=>{});
    }
  }
  function changed(n){
    check(Number.isSafeInteger(n)&&n>=1,'编辑版本号无效');
    if(n>revision){revision=n;dirty=true;}
  }
  function checkpoint(project,n){
    return serial(async()=>{
      if(!dirty||n!==revision||n<=lastCheckpoint)return;
      const bytes=Buffer.from(await run('encode',project));
      if(!dirty||n!==revision)return;
      const draft=await remember(bytes);
      await publish({...state,draft});lastCheckpoint=n;
    });
  }
  function save(project,as=false,n=revision){
    return serial(async()=>{
      let dest=as?null:state.path;
      if(!dest)dest=await pickSave(project.name);
      if(!dest)return null;
      check(path.isAbsolute(dest)&&path.extname(dest).toLowerCase()==='.zip','请选择 ZIP 工程文件名');
      const bytes=Buffer.from(await run('encode',project)),previous=await optionalStat(dest);
      // A named save only replaces the exact bytes that were opened/last saved.
      let expected=null;
      if(previous){
        check(previous.isFile()&&!previous.isSymbolicLink(),'请选择普通 ZIP 文件');
        const oldHash=sha(await readBounded(dest));
        if(dest===state.path&&state.saved&&!as)check(oldHash===state.saved,'磁盘工程已被其他程序修改，请使用另存为');
        else if(!await confirmReplace(dest))return null;
        expected=oldHash;
      }
      const saved=await remember(bytes);
      await atomicWrite(dest,bytes,expected?async()=>{
        check(sha(await readBounded(dest))===expected,'保存期间文件已改变，请另存为');
      }:null,Boolean(expected));
      await publish({...state,saved,draft:null,path:dest,projectId:project.id});
      dirty=n!==revision;lastCheckpoint=Math.max(lastCheckpoint,n);
      return dest;
    });
  }
  function open(){return serial(async()=>{
    const file=await pickOpen();if(!file)return null;
    const {project,bytes}=await run('open',file),saved=await remember(Buffer.from(bytes));
    await publish({...blank(),path:file,saved,projectId:project.id});dirty=false;lastCheckpoint=revision;
    return project;
  });}
  function restore(){return serial(async()=>{
    if(recoveryError)throw recoveryError;
    const hash=state.draft||state.saved;if(!hash)return null;
    const {project,hash:actual}=await run('open',snapshot(hash));check(actual===hash,'草稿文件校验失败');
    return project;
  });}
  function reset(){return serial(async()=>{await publish(blank());dirty=false;lastCheckpoint=revision;});}
  function discard(){return serial(async()=>{await publish({...state,draft:null});dirty=false;lastCheckpoint=revision;});}
  function importPng(){return serial(async()=>{const file=await pickPng();return file?run('png',file):null;});}
  function exportGame(project,options){return serial(async()=>{const parent=await pickDirectory();return parent?run('export',parent,project,options):null;});}
  return {changed,checkpoint,restore,open,save,reset,discard,importPng,exportGame,status:()=>({dirty,path:state.path})};
}
module.exports={createVfxSession};
