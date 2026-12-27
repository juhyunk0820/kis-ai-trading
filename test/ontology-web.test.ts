import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../web/ontology.js',import.meta.url),'utf8');
function harness(){
  const snapshot={mode:'paper',canManageStrategy:true};
  const page={markup:'',open:false,epoch:1,dialogContext:null,snapshot};
  const calls:string[]=[];
  let handler:(e:unknown)=>Promise<void>;
  let answer:unknown;
  const context=Object.assign(page,{
    URLSearchParams,esc:(x:unknown)=>String(x).replaceAll('<','&lt;'),
    document:{addEventListener:(event:string,fn:typeof handler)=>{if(event==='click')handler=fn;}},
    byId:()=>page,
    dialog:(_title:string,html:string,ctx:null)=>{page.markup=html;page.dialogContext=ctx;page.open=true;},
    request:(url:string)=>{calls.push(url);return answer;}
  });
  const ui=runInNewContext(script+'\nontologyView',context);
  return {ui,page,snapshot,calls,reply:(data:unknown)=>{answer=data;},
    click:(onto:string,oref?:string)=>handler({target:{closest:()=>({dataset:{onto,oref}})}})};
}

test('judgment history stays private on owner change and rejects stale responses',async()=>{
  const h=harness();
  assert.equal(h.ui.home({...h.snapshot,mode:'live'}),'');
  h.snapshot.canManageStrategy=false;
  await h.ui.open();
  assert.equal(h.calls.length,0);
  h.snapshot.canManageStrategy=true;
  const pending=Promise.withResolvers<unknown>();
  h.reply(pending.promise);
  const query=h.ui.open({market:'US'});
  h.page.epoch++;
  pending.resolve({market:'US',day:'2026-12-28',entries:[{name:'stale'}],days:[]});
  await query;
  assert.doesNotMatch(h.page.markup,/stale/);
});

test('filtered decisions distinguish missing evidence, cumulative fills and an edition linked to the selected decision',async()=>{
  const h=harness(),ref='decision:plan-US-2026-12-28:S1';
  h.reply({market:'US',day:'2026-12-28',days:[],entries:[{name:'<X>',symbol:'ABC',ref,kind:'buy'}]});
  await h.ui.open({market:'US',day:'2026-12-28',symbol:'ABC'});
  assert.match(h.calls[0]!,/symbol=ABC/);
  assert.match(h.page.markup,/&lt;X>/);
  h.reply({market:'US',day:'2026-12-28',symbol:'ABC',delivery:'verified',kind:'buy',otherSources:[],
    documents:[{title:'news',edition:'edition:111',path:'news[0]'}],
    execution:{status:'partial',quantity:4,filled:2,checks:[],observations:[{filled:2},{filled:1}]}});
  await h.click('pick',ref);
  assert.match(h.page.markup,/부분 체결/);
  assert.match(h.page.markup,/누적 2주/);
  assert.doesNotMatch(h.page.markup,/누적 3주/);
  assert.match(h.page.markup,/미확인/);
  h.reply({title:'Evidence',mentions:[]});
  await h.click('edition','edition:111');
  assert.equal(new URL(h.calls[2]!,'http://localhost').searchParams.get('decision'),ref);
  assert.match(h.page.markup,/Evidence/);
});
