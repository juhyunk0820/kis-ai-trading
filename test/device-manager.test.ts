import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../web/device-manager.js',import.meta.url),'utf8');
const markup = readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
type Element = {
  value:string; hidden:boolean; textContent:string; children:Element[];
  onclick:()=>unknown; onsubmit:(e:unknown)=>Promise<void>;
};
function browser(request:(path:string,body?:Record<string,unknown>)=>Promise<unknown>) {
  const items = new Map<string,Element>();
  function node():Element {
    return {
      textContent:'',hidden:true,value:'',children:[],focus(){},setAttribute(){},
      classList:{toggle(){}},querySelectorAll(){return [];},
      append(...values:Element[]){ (this as Element).children.push(...values); },
      replaceChildren(...values:Element[]){ (this as Element).children=values; }
    } as unknown as Element;
  }
  function getElementById(id:string) {
    assert(markup.includes('id="'+id+'"'),id);
    if (!items.has(id)) items.set(id,node());
    return items.get(id)!;
  }
  const manager=runInNewContext(script+'\ndesktopManager',{request,document:{getElementById,createElement:node}});
  const get=(key:string)=>getElementById('dm'+key);
  const show=(canManageStrategy=true)=>manager.show('account',{canManageStrategy});
  const submit=()=>get('Form').onsubmit({preventDefault(){}});
  return {get,show,submit,reset:manager.reset,root:getElementById('deviceManager')};
}

test('Windows profile stays hidden for guests and discards late replies after logout',async()=>{
  let count=0;
  let respond!:(arg:unknown)=>void;
  const profile=new Promise(resolve=>{respond=resolve;});
  const ui=browser(async path=>{
    count++;
    return path.endsWith('login-id')?profile:{sessions:[]};
  });
  await ui.show(false);
  assert(ui.root.hidden);
  assert.equal(count,0);
  const old=ui.show();
  ui.reset();
  respond({loginId:'previous-user'});
  await old;
  assert(ui.root.hidden);
  assert.equal(ui.get('LoginId').textContent,'');
  assert.equal(ui.get('Password').value,'');
});

test('profile changes and device revocation each require a new password confirmation, unaffected by desk ticks',async()=>{
  const id='729dbcc6-1ec6-4b75-9868-fa87911bf8a4';
  const date=Date.parse('2026-01-10T00:00:00Z');
  const devices=[{id,createdAt:date,lastUsedAt:date,expiresAt:date+86400000}];
  let loginId:string|null=null;
  let reads=0;
  const actions:Record<string,unknown>[]=[];
  const ui=browser(async(path,body)=>{
    if (!body) {
      reads++;
      return path.endsWith('login-id')?{loginId}:{sessions:devices};
    }
    actions.push({...body});
    if (body.password!=='temporary') throw Object.assign(Error('다시 확인하세요.'),{status:403});
    if (path.endsWith('login-id')) loginId=String(body.loginId);
    return {ok:true};
  });
  await ui.show();
  const {get,submit}=ui;
  assert.equal(get('Edit').textContent,'아이디 등록');
  get('Edit').onclick();
  get('Id').value='tester';
  get('Password').value='incorrect';
  await ui.show();
  assert.equal(reads,2);
  assert.equal(get('Password').value,'incorrect');
  await submit();
  assert.equal(get('Password').value,'');
  assert.equal(get('Status').textContent,'다시 확인하세요.');
  get('Password').value='temporary';
  await submit();
  assert.equal(get('LoginId').textContent,'tester');
  assert(get('Form').hidden);
  get('List').children[0].children[2].onclick();
  assert.equal(get('Password').value,'');
  get('Password').value='temporary';
  await submit();
  assert.deepEqual(actions.at(-1),{password:'temporary',id});
  get('All').onclick();
  assert.equal(get('Password').value,'');
  get('Password').value='temporary';
  await submit();
  assert.deepEqual(actions.at(-1),{password:'temporary',revokeAll:true});
  get('All').onclick();
  get('Password').value='not retained';
  await ui.show(false);
  assert(ui.root.hidden);
  assert.equal(get('Password').value,'');
  assert.equal(get('List').children.length,0);
});
