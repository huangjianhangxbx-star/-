'use strict';
// PNG decode/composition, SHA and ZIP encoding can outlast an animation frame.
const {parentPort,workerData}=require('node:worker_threads');
const {PNG}=require('pngjs');
const {encodeProject,decodeProject,readBounded,pngDimensions,LIMITS,pngPrefix}=require('./vfx-store.cjs');
const {sha}=require('../workflow/store.cjs');
const {exportFrames}=require('./vfx-export.cjs');
const path=require('node:path');
async function run({op,args}){
  switch(op){
    case 'encode':return encodeProject(args[0]);
    case 'decode':return decodeProject(args[0]);
    case 'open':{
      const bytes=await readBounded(args[0]);return {project:decodeProject(bytes),bytes,hash:sha(bytes)};
    }
    case 'png':{
      const bytes=await readBounded(args[0],LIMITS.imageBytes),size=pngDimensions(bytes);
      PNG.sync.read(bytes,{checkCRC:true});return {name:path.basename(args[0]),dataUrl:pngPrefix+bytes.toString('base64'),...size};
    }
    case 'export':return exportFrames(...args);
    default:throw Error('未知特效文件操作');
  }
}
run(workerData).then(value=>parentPort.postMessage({value})).catch(error=>parentPort.postMessage({error:error.message}));
