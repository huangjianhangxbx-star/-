export const toolNames={
 brush:'画笔',eraser:'橡皮',pick:'取色',fill:'填充',line:'直线',curve:'曲线',
 select:'框选',transform:'变形',hand:'平移',pivot:'挂点'
} as const;
export type Tool=keyof typeof toolNames;
type Bindings=Record<Tool,string>;
export const defaultBindings:Readonly<Bindings>=Object.freeze({
 brush:'B',eraser:'E',pick:'I',fill:'G',line:'',curve:'',select:'M',transform:'V',hand:'H',pivot:''
});
const toolIds=Object.keys(toolNames) as Tool[];
const settingsKey='vfx-tool-shortcuts/1';

export function loadBindings(raw:string|null):Bindings {
 if(raw){
  try{
   const saved:unknown=JSON.parse(raw);
   if(saved&&typeof saved==='object'){
    const result={...defaultBindings};
    const used=new Set<string>();
    for(const id of toolIds){
     const key=(saved as Record<string,unknown>)[id];
     if(typeof key!=='string'||(key&&(!/^(Shift\+)?[A-Z0-9]$/.test(key)||used.has(key))))return {...defaultBindings};
     result[id]=key;if(key)used.add(key);
    }
    return result;
   }
  }catch{/* A missing or unreadable preference starts with the original bindings. */}
 }
 return {...defaultBindings};
}

type KeyStroke=Pick<KeyboardEvent,'code'|'key'|'shiftKey'|'ctrlKey'|'altKey'|'metaKey'>;
export function shortcutKey(e:KeyStroke):string{
 if(e.ctrlKey||e.altKey||e.metaKey)return '';
 const physical=/^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code);
 const key=physical?(physical[1]||physical[2]):(!e.code&&/^[a-z0-9]$/i.test(e.key)?e.key.toUpperCase():'');
 return key?(e.shiftKey?'Shift+':'')+key:'';
}

export function mountToolShortcuts(host:HTMLElement,beforeOpen:()=>void){
 let bindings=loadBindings(null);
 try{bindings=loadBindings(localStorage.getItem(settingsKey));}catch{/* Preferences may be unavailable. */}
 const toolbar=host.querySelector<HTMLElement>('[role=toolbar]')!;
 const action=document.createElement('button');action.type='button';action.id='vfx-shortcuts-open';action.textContent='快捷键…';
 toolbar.append(action);

 const dialog=document.createElement('dialog');dialog.id='vfx-shortcuts';
 dialog.setAttribute('aria-labelledby','vfx-shortcuts-title');
 dialog.innerHTML=`<h2 id="vfx-shortcuts-title">绘画工具快捷键</h2>
 <p>点击工具的键位，然后按字母、数字或 Shift 组合键。按退格键清除该键位。</p>
 <div class="vf-bindings"></div>
 <p id="vfx-shortcuts-status" role="status" aria-live="polite"></p>
 <div class="vf-shortcut-actions"><button type="button" id="vfx-shortcuts-defaults">恢复默认</button>
 <button type="button" id="vfx-shortcuts-cancel">取消</button><button type="button" id="vfx-shortcuts-save" class="primary">保存快捷键</button></div>`;
 host.append(dialog);
 const feedback=dialog.querySelector<HTMLElement>('[role=status]')!;
 const table=dialog.querySelector<HTMLElement>('.vf-bindings')!;
 const fields=new Map<Tool,HTMLButtonElement>();
 let draft={...bindings},armed:Tool|null=null;
 let opener:HTMLButtonElement=action;
 function refreshFields(){
  for(const [id,button] of fields){
   button.textContent=armed===id?'请按键…':draft[id]||'未绑定';
   button.setAttribute('aria-label',toolNames[id]+'键位，'+(draft[id]||'未绑定'));
   button.setAttribute('aria-pressed',String(id===armed));
  }
 }
 function reflectBindings(){
  for(const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-tool]')){
   const id=button.dataset.tool as Tool,key=bindings[id];
   button.title=toolNames[id]+(key?'（'+key+'）':'')+' · 双击设置快捷键';
   if(key)button.setAttribute('aria-keyshortcuts',key);else button.removeAttribute('aria-keyshortcuts');
  }
 }
 function arm(id:Tool){
  armed=id;refreshFields();fields.get(id)!.focus();
  feedback.textContent='正在设置「'+toolNames[id]+'」';
 }
 for(const id of toolIds){
  const row=document.createElement('div'),label=document.createElement('span'),b=document.createElement('button');
  label.textContent=toolNames[id];b.type='button';b.dataset.bind=id;b.onclick=()=>arm(id);
  fields.set(id,b);row.append(label,b);table.append(row);
 }
 function open(button:HTMLButtonElement,id?:Tool){
  if(dialog.open)return;
  beforeOpen();opener=button;draft={...bindings};armed=null;refreshFields();feedback.textContent='';
  dialog.showModal();
  if(id)arm(id);
 }
 action.onclick=()=>open(action);
 for(const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-tool]')){
  button.ondblclick=()=>open(button,button.dataset.tool as Tool);
 }
 dialog.addEventListener('keydown',e=>{
  e.stopPropagation();
  if(!armed||e.isComposing||e.key==='Escape'||e.key==='Tab')return;
  if(e.key==='Shift')return;
  e.preventDefault();
  if(e.repeat)return;
  const clear=e.key==='Backspace'&&!e.ctrlKey&&!e.metaKey&&!e.altKey;
  const key=shortcutKey(e);
  if(!key&&!clear){feedback.textContent='请按 A–Z、0–9 或搭配 Shift；退格键可清除。';return;}
  const other=key&&toolIds.find(id=>id!==armed&&draft[id]===key);
  if(other){feedback.textContent=key+' 已用于「'+toolNames[other]+'」，请改用其他键，或先清除已有绑定。';return;}
  draft[armed]=key;feedback.textContent=toolNames[armed]+(key?' → '+key:' 已清除')+'，保存后生效。';armed=null;refreshFields();
 });
 // Tab or pointer navigation must not record the next key against a previous row.
 dialog.addEventListener('focusout',e=>{
  if(armed&&e.target===fields.get(armed)){armed=null;refreshFields();feedback.textContent='';}
 });
 dialog.querySelector<HTMLButtonElement>('#vfx-shortcuts-defaults')!.onclick=()=>{
  draft={...defaultBindings};armed=null;refreshFields();feedback.textContent='已载入默认键位，保存后生效。';
 };
 dialog.querySelector<HTMLButtonElement>('#vfx-shortcuts-cancel')!.onclick=()=>dialog.close();
 dialog.querySelector<HTMLButtonElement>('#vfx-shortcuts-save')!.onclick=()=>{
  try{localStorage.setItem(settingsKey,JSON.stringify(draft));}
  catch{feedback.textContent='无法保存到本机，请检查工坊配置目录是否可写。';return;}
  bindings={...draft};reflectBindings();dialog.close();
 };
 dialog.addEventListener('close',()=>{armed=null;opener.focus({preventScroll:true});});
 reflectBindings();
 return {toolFor(e:KeyboardEvent){const key=shortcutKey(e);return key?toolIds.find(id=>bindings[id]===key):undefined;}};
}
