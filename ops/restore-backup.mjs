// 외부 저장소(R2) 백업에서 DB를 되살린다. 앱을 멈춘 뒤 같은 이미지로 한 번 실행한다:
//   docker compose stop app gateway
//   docker compose run --rm --no-deps app node ops/restore-backup.mjs            (완성된 백업 날짜 목록)
//   docker compose run --rm --no-deps app node ops/restore-backup.mjs --date 2026-12-10            (내용만 확인)
//   docker compose run --rm --no-deps app node ops/restore-backup.mjs --date 2026-12-10 --confirm  (표를 백업 내용으로 바꿈)
//   docker compose start app gateway
// 자격은 credentials.json의 r2 칸(ops/Register-Credentials.ps1 -Provider R2)을 쓴다. 전부 한 트랜잭션이라 실패하면 바뀌지 않는다.
import { credentials } from '../src/config.ts';
import { db, initDb } from '../src/db.ts';
import { ObjectStore, r2Config } from '../src/object-store.ts';
import { listBackups, readManifest, restoreBackup } from '../src/backup.ts';

const args = process.argv.slice(2);
const at = args.indexOf('--date');
const date = at >= 0 ? args[at + 1] : null;
const r2 = r2Config((await credentials()).r2);
if (!r2) { console.error('R2 자격이 등록되지 않았습니다. ops/Register-Credentials.ps1 -Provider R2 를 먼저 실행하세요.'); process.exit(2); }
const store = new ObjectStore(r2);
try {
  if (!date) {
    const dates = await listBackups(store);
    console.log(dates.length ? '완성된 백업:\n' + dates.join('\n') : '완성된 백업이 없습니다.');
  } else if (!args.includes('--confirm')) {
    const m = await readManifest(store, date);
    if (!m) throw new Error(date + ' 백업이 없거나 완성되지 않았습니다.');
    console.log(`${m.date} (${m.mode}) ${m.tables.length}개 표, ${m.tables.reduce((s, t) => s + t.rows, 0)}행. 바꾸려면 --confirm 을 붙여 다시 실행하세요.`);
  } else {
    await initDb();
    const r = await restoreBackup(store, date);
    console.log(`복원 완료: ${r.tables.length}개 표, ${r.tables.reduce((s, t) => s + t.rows, 0)}행.` + (r.skipped.length ? ` 지금 스키마에 없는 표: ${r.skipped.join(', ')}` : ''));
  }
} catch (e) {
  console.error('복원 실패: ' + (e instanceof Error ? e.message : String(e)));
  process.exitCode = 1;
} finally {
  await db.end();
}
