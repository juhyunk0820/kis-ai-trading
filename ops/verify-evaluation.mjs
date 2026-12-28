// Run from repository root. No account details or snapshot files leave process memory / container tmpfs.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {syntheticEvaluation} from '../src/evaluation-fixture.ts';
import {linkOutcomes,scoreOutcomes,validateResults} from '../src/evaluation.ts';

function docker(args, input, diagnostic=false) {
  const r=spawnSync('docker',args,{input,timeout:300000,maxBuffer:134217728,windowsHide:true});
  if(r.status!==0){
    if(diagnostic)process.stderr.write(r.stderr.toString().slice(-1000));
    throw Error('Isolated evaluation failed, stage '+args[0]+' ('+r.status+')');
  }
  return r.stdout;
}
const app='kis-ai-production-paper-app-1';
const files=['evaluation-data.ts','evaluation-snapshot.ts','evaluation-nav.ts','nav-review.ts','evaluation-calendar.ts','ontology.ts','config.ts'];
// On an older paper server stage the readers and their account-scope dependencies.
// Never change the running code or initialise/migrate the trading DB during this check.
function paper(staging){
  const exec=['exec','-i','-e','PGOPTIONS=-c default_transaction_read_only=on',app,'node','--input-type=module','-'];
  const dir=staging?docker(exec,`
    import {mkdtempSync,symlinkSync} from 'node:fs';
    if(process.env.APP_MODE!=='paper')throw Error();
    const d=mkdtempSync('/tmp/kis-eval-');
    symlinkSync('/app/src/market-calendar.ts',d+'/market-calendar.ts');
    process.stdout.write(d);
  `).toString():'/app/src';
  if(staging&&!/^\/tmp\/kis-eval-[a-zA-Z0-9]{6}$/.test(dir))throw Error('Unexpected temp directory');
  try {
    if(staging)for(const file of files){
      // The application root is read-only. Only the unprivileged service UID writes to its own tmpfs.
      docker(['exec','-i',app,'node','--input-type=module','-e',
        "import {writeFileSync,readFileSync} from 'node:fs';writeFileSync(process.argv[1],readFileSync(0),{mode:0o600,flag:'wx'})",
        dir+'/'+file],readFileSync('src/'+file));
    }
    return docker(exec,`
      import {db} from './src/db.ts';
      import {marketClock} from './src/market-calendar.ts';
      import {snapshotForEvaluation} from '${dir}/evaluation-snapshot.ts';
      const now=new Date();
      if(process.env.APP_MODE!=='paper'||['KR','US'].some(m=>!['post','closed'].includes(marketClock(m,now).phase)))
        throw Error('Outside validation window');
      if((await db.query("SELECT 1 FROM orders WHERE status='sending' LIMIT 1")).rowCount)throw Error('Active submission');
      const frozen=await snapshotForEvaluation(db,'paper');
      await db.end();
      process.stdout.write(JSON.stringify(frozen));
    `);
  } finally {
    if(staging)docker(exec,`
      import {unlinkSync,rmdirSync} from 'node:fs';
      const d='${dir}';
      for(const name of ${JSON.stringify([...files,'market-calendar.ts'])}){
        try{unlinkSync(d+'/'+name);}catch(e){if(e.code!=='ENOENT')throw e;}
      }
      rmdirSync(d);
    `);
  }
}

const [mode,option]=process.argv.slice(2);
if(!['fixture','paper'].includes(mode)||option&&option!=='--stage-readers')throw Error('Use fixture or paper');
const bytes=mode==='fixture'?Buffer.from(JSON.stringify(syntheticEvaluation())):paper(option==='--stage-readers');
const input=JSON.parse(bytes.toString());
if(input.mode!==mode)throw Error('Environment mismatch');
const result=scoreOutcomes(input,linkOutcomes(input));
validateResults(input,result);
const status=JSON.parse(docker(['run','-i','--rm','--network','none','--cpus=2','--memory=2g','--cap-drop=ALL',
  '--security-opt=no-new-privileges','--tmpfs','/work:rw,uid=50000,gid=0,mode=0700','--tmpfs','/input:rw,uid=50000,gid=0,mode=0700',
  'kis-eval04-airflow:local'],bytes,mode==='fixture').toString());
if(status.mode!==mode||!status.matching||status.records!==result.records.length||status.runs!==result.runCount)
  throw Error('Comparison failed');
console.log(JSON.stringify({mode,matched:true,runs:result.runCount,legacyRuns:result.legacyRuns,records:result.records.length,
  orders:input.orders.filter(o=>o.quantity!==null).length,autoFills:result.legacyStats[0].filled+result.stats[0].filled,
  observedPrices:input.prices.length,navAvailable:result.portfolio.returnPct!==null,
  standaloneSeconds:status.standaloneSeconds,dagSeconds:status.dagSeconds,peakChildKiB:status.peakChildKiB}));
