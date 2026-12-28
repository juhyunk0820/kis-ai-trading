import {performanceView} from './performance.js';

const bridge=window.chrome?.webview;
const root=document.getElementById('performance');
const pages={portfolio:'overview',profitCalendar:'calendar',compare:'compare'};
const post=message=>(bridge||window.ReactNativeWebView)?.postMessage(JSON.stringify(message));
let active=false;
function handle(raw){
  let m;
  try{m=typeof raw==='string'?JSON.parse(raw):raw;}catch{return;}
  if(m?.type==='refresh'&&active)return performanceView.refresh();
  if(active||m?.type!=='init'||typeof m.token!=='string'||!['home','overview','compare','calendar'].includes(m.tab))return;
  active=true;
  clearInterval(handshake);
  document.documentElement.dataset.theme=m.theme==='light'?'light':'dark';
  const request=async()=>{
    const result=await fetch('/api/performance',{headers:{Authorization:'Bearer '+m.token},cache:'no-store',redirect:'error'});
    if(result.status===401)post({type:'expired'});
    if(!result.ok)throw Error('조회 실패');
    return result.json();
  };
  const options={
    request, snapshot:{mode:m.mode}, owner:m.owner===true, initial:{from:m.from,to:m.to},
    focus:m.symbol?{symbol:m.symbol,market:m.market}:null,
    navigate:(page,focus)=>post({type:'navigate',page:pages[page]||page,...focus}),
    range:r=>post({type:'range',...r})
  };
  if(m.tab==='home')performanceView.home(root,null,options);
  else performanceView.open({...options,tab:({overview:'portfolio',compare:'compare',calendar:'profitCalendar'})[m.tab]});
}
if(bridge)bridge.addEventListener('message',e=>handle(e.data));
else window.addEventListener('message',e=>{if(e.origin===location.origin)handle(e.data);});
let height=0;
new ResizeObserver(()=>{
  const next=Math.min(12000,Math.ceil(root.getBoundingClientRect().height)+2);
  if(active&&next>2&&next!==height){height=next;post({type:'height',height});}
}).observe(root);
const ready=()=>post({type:'ready'});
const handshake=setInterval(ready,450);
setTimeout(()=>clearInterval(handshake),12000);
setInterval(()=>{if(active&&document.visibilityState==='visible')performanceView.sync();},30000);
ready();
