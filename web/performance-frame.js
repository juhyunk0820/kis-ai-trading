import {performanceView} from './performance.js';

const bridge=window.chrome?.webview;
const root=document.getElementById('performance');
const pages={portfolio:'overview',profitCalendar:'calendar',compare:'compare'};
const post=message=>(bridge||window.ReactNativeWebView)?.postMessage(JSON.stringify(message));
let active=false,scope,controller,height=0;
function reportSize(){
  const next=Math.min(12000,Math.ceil(root.getBoundingClientRect().height)+2);
  if(active&&next>2&&next!==height){height=next;post({type:'height',height,viewId:scope.viewId});}
}
function handle(raw){
  let m;
  try{m=typeof raw==='string'?JSON.parse(raw):raw;}catch{return;}
  if(m?.type==='refresh'&&active)return performanceView.refresh();
  if(m?.type==='pause'){
    active=false;
    controller?.abort();
    performanceView.leave();
    return;
  }
  if(m?.type!=='init'||typeof m.token!=='string'||!m.token||!['home','overview','compare','calendar'].includes(m.tab))return;
  if(active && m.viewId===scope.viewId)return;
  controller?.abort();
  if(scope&&(scope.token!==m.token||scope.mode!==m.mode||scope.owner!==m.owner))performanceView.reset();
  scope=m;
  active=true;
  height=0;
  const send=message=>{if(active&&scope===m)post({...message,viewId:m.viewId});};
  clearInterval(handshake);
  document.documentElement.dataset.theme=m.theme==='light'?'light':'dark';
  const request=async()=>{
    const pending=controller=new AbortController();
    const timer=setTimeout(()=>pending.abort(),25000);
    try{
      const result=await fetch('/api/performance',{headers:{Authorization:'Bearer '+m.token},cache:'no-store',redirect:'error',signal:pending.signal});
      if(result.status===401||result.status===403)send({type:'expired'});
      if(!result.ok)throw Object.assign(Error('조회 실패'),{status:result.status});
      return await result.json();
    }finally{clearTimeout(timer);}
  };
  const options={
    request, snapshot:{mode:m.mode}, owner:m.owner===true, initial:{from:m.from,to:m.to},
    focus:m.symbol?{symbol:m.symbol,market:m.market}:m.tab==='home'?null:{symbol:''},
    navigate:(page,focus)=>send({type:'navigate',page:pages[page]||page,...focus}),
    range:r=>send({type:'range',...r}),
    revalidate:true
  };
  if(m.tab==='home')performanceView.home(root,options.snapshot,options);
  else performanceView.open({...options,tab:({overview:'portfolio',compare:'compare',calendar:'profitCalendar'})[m.tab]});
  // Same-height tab switches need an acknowledgement even without a resize.
  if(m.viewId!==undefined)reportSize();
}
if(bridge)bridge.addEventListener('message',e=>handle(e.data));
else window.addEventListener('message',e=>{if(e.origin===location.origin)handle(e.data);});
new ResizeObserver(reportSize).observe(root);
const ready=()=>post({type:'ready',reuse:true});
const handshake=setInterval(ready,450);
setTimeout(()=>clearInterval(handshake),12000);
setInterval(()=>{if(active&&document.visibilityState==='visible')performanceView.sync();},30000);
ready();
