// Calendar and workflow logic checks, without installing a browser or packages.
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const nodes = new Map();
const makeNode = key => {
  if (!nodes.has(key)) nodes.set(key, {
    innerHTML:'',textContent:'',hidden:false,disabled:false,style:{},value:'',open:false,
    classList:{add(){},remove(){},toggle(){}},
    addEventListener(){},setAttribute(){},append(){},querySelectorAll(){return [];},
    showModal(){this.open=true;},close(){this.open=false;},pause(){},play(){return Promise.resolve();}
  });
  return nodes.get(key);
};
const sandbox = {
  document:{querySelector:makeNode,addEventListener(){},body:{style:{}}},
  navigator:{onLine:true},
  window:{addEventListener(){},matchMedia:()=>({matches:false})},
  sessionStorage:{getItem(){return null;},setItem(){},removeItem(){}},
  URL,Intl,Date,Map,JSON,console,performance,
  setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){},
  fetch:async()=>({ok:true,json:async()=>({clips:[],today:'2026-12-25',timezone:'Europe/Rome',limit:180})})
};
const context = vm.createContext(sandbox);
vm.runInContext(readFileSync(new URL('../static/app.js',import.meta.url),'utf8'),context);
await new Promise(resolve=>setImmediate(resolve));
const run = code => vm.runInContext(code,context);

assert.equal(makeNode('#month-label').textContent,'Dicembre 2026');
assert.equal((makeNode('#calendar-grid').innerHTML.match(/data-day=/g)||[]).length,31);
assert.equal((makeNode('#calendar-grid').innerHTML.match(/class="day-spacer"/g)||[]).length,1); // Tuesday.
assert.equal((makeNode('#calendar-grid').innerHTML.match(/class="day future"/g)||[]).length,6);
assert.equal(makeNode('#next-month').disabled,true);
run("changeMonth(-1)");
assert.equal(makeNode('#month-label').textContent,'Novembre 2026');
assert.equal((makeNode('#calendar-grid').innerHTML.match(/data-day=/g)||[]).length,30);
run("state.month='2024-02'; render()");
assert.equal((makeNode('#calendar-grid').innerHTML.match(/data-day=/g)||[]).length,29);
run("chooseDay('2026-12-24')");
assert.match(makeNode('#sheet-content').innerHTML,/Registra un secondo/);
assert.equal(run('state.context.day'),'2026-12-24');
run("state.clips.set('2026-12-24',{date:'2026-12-24',revision:'abc',video:'/media/abc.mp4',thumbnail:'/media/abc.jpg'}); chooseDay('2026-12-24')");
assert.match(makeNode('#sheet-content').innerHTML,/Sostituisci questo ricordo/);
assert.equal(run('state.context.revision'),'abc');
run("state.pending={url:'blob:test',start:0,blob:{type:'video/mp4'},recorded:true}; showPreview()");
assert.match(makeNode('#sheet-content').innerHTML,/Il ricordo precedente resta al suo posto/);
assert.match(makeNode('#sheet-content').innerHTML,/Conferma questo secondo/);
run('closeSheet()');
assert.equal(run('state.view'),'discard');
assert.equal(run('state.pending.url'),'blob:test');
run('closeSheet(true)');
assert.equal(run('state.pending'),null);
assert.equal(makeNode('#sheet').open,false);
run('showExport()');
assert.match(makeNode('#sheet-content').innerHTML,/Crea video MP4/);
assert.equal(makeNode('#export-duration').textContent,'1 secondo');
assert.equal(run('secondsLabel(180)'),'3 min');
assert.equal(run('secondsLabel(61)'),'1 min 1 s');
console.log('Frontend: month alignment, leap year, future days, date selection, replacement revision, preview, discard protection, export selection and durations passed.');
