import assert from 'node:assert/strict';
import test from 'node:test';
import {defaultBindings,loadBindings,shortcutKey} from '../desktop/vfx-shortcuts.ts';

test('original tools keep their keys until customized',()=>{
 const b=loadBindings(null);assert.equal(b.brush,'B');assert.equal(b.pick,'I');assert.equal(b.line,'');
});
test('load a complete saved map; corrupt or duplicate settings fall back to defaults',()=>{
 const custom={...defaultBindings,brush:'Shift+2',pick:''};
 assert.deepEqual(loadBindings(JSON.stringify(custom)),custom);
 assert.deepEqual(loadBindings(JSON.stringify({...custom,line:'Shift+2'})),defaultBindings);
 assert.deepEqual(loadBindings('{'),defaultBindings);
});
test('key capture uses the physical letter or number, including shifted digits; reserves editing commands',()=>{
 const basic={code:'Digit2',key:'@',shiftKey:true,ctrlKey:false,altKey:false,metaKey:false};
 assert.equal(shortcutKey(basic),'Shift+2');
 assert.equal(shortcutKey({...basic,code:'KeyB',key:'b',shiftKey:false}),'B');
 assert.equal(shortcutKey({...basic,code:'KeyS',ctrlKey:true}),'');
 assert.equal(shortcutKey({...basic,code:'Space',key:' '}),'');
});
