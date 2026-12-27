// Run one step at a time with the app stopped. No automatic promotion. See docs/recovery.md.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { credentials, mode } from '../src/config.ts';

async function readPassword() {
  if (!process.stdin.isTTY) throw Error('오너 비밀번호는 대화형 터미널에 입력하세요.');
  const silent = new Writable({write(_chunk,_enc,done){done();}});
  const terminal = createInterface({input:process.stdin,output:silent,terminal:true,historySize:0});
  process.stdout.write('오너 비밀번호 (표시되지 않음) ');
  try { return await terminal.question(''); }
  finally { terminal.close(); process.stdout.write('\n'); }
}
async function run() {
  const {values:{date,confirm,target,release}} = parseArgs({options:{
    date:{type:'string'}, confirm:{type:'boolean'}, target:{type:'string'}, release:{type:'string'}
  }});
  if (confirm || target || release) {
    if (!confirm || !/^recovery_[a-z0-9_]{1,48}$/.test(target ?? '') || !!release===!!date ||
        process.env.DATABASE_URL || target===process.env.DB_NAME)
      throw Error('복원 또는 해제는 --date 또는 --release 하나와 --target recovery_... --confirm 이 필요합니다. 기존 DB 연결을 사용할 수 없습니다.');
    // db.ts reads the environment at module load. Import it only after choosing the isolated DB.
    process.env.DB_NAME = target;
  }
  const {db} = await import('../src/db.ts');
  try {
    const keys = await credentials();
    if (release) {
      if (mode!=='paper' || !keys.kis) throw Error('KIS 모의계좌에서만 복구 잠금을 해제할 수 있습니다.');
      const {KisClient} = await import('../src/kis/client.ts');
      const {releaseRecoveredPaper} = await import('../src/recovery.ts');
      const proof = await releaseRecoveredPaper(db,new KisClient('paper',keys.kis),release,await readPassword());
      console.log('모의 원장과 잔고 확인 완료', proof);
      console.log('복구 잠금만 해제했습니다. 비상 정지와 자율 운용 중지는 유지됩니다.');
      return;
    }
    const {ObjectStore,r2Config} = await import('../src/object-store.ts');
    const {listBackups,readManifest,restoreBackup} = await import('../src/backup.ts');
    const r2 = r2Config(keys.r2);
    if (!r2) throw Error('R2 자격 등록이 필요합니다.');
    const store = new ObjectStore(r2);
    if (!date) {
      const dates = await listBackups(store);
      console.log(dates.join('\n') || '백업이 없습니다.');
    } else if (!confirm) {
      const m = await readManifest(store,date);
      if (!m) throw Error('백업이 없거나 완성되지 않았습니다.');
      console.log(`${m.date} (${m.mode}, v${m.version}) ${m.tables.length}개 표, ${m.tables.reduce((s,t)=>s+t.rows,0)}행.`);
      if (m.version!==2) console.log('구형 백업은 조회만 가능합니다.');
    } else {
      const restored = await restoreBackup(store,date,db);
      console.log(`격리 복원 완료 · ${restored.tables.length}개 표 · 복구 세대 ${restored.generation}`);
      console.log('복구 세대를 별도로 기록하세요. 오너 승인과 모의 원장 대조 전에는 앱 기동이 차단됩니다.');
    }
  } finally {
    await db.end();
  }
}
try { await run(); }
catch (e) {
  console.error('복구 중단 ·', e instanceof Error ? e.message : '절차와 환경을 확인하세요.');
  process.exitCode = 1;
}
