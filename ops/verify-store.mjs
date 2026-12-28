// Run the SQL migration and order-projection tests against the current development fixture only.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const project = process.argv[2];
assert.match(project ?? '', /^(?:kis-ci-[0-9]+-[0-9]+|kis-ai-development-fixture)$/);
assert.equal(process.env.APP_MODE, 'fixture');
assert.equal(process.env.DEPLOY_ENV, 'development');
const testDir = fileURLToPath(new URL('../test', import.meta.url));
// Advisory locks belong to a database, not a schema. Keep the fixture worker
// running while the recovery checks exercise their own worker lock.
const database = 'store_test_' + randomUUID().replaceAll('-', '');
const manage = command => execFileSync('docker', ['compose','-p',project,'exec','-T','db',
  command,'-U','trading',database], {stdio:'inherit',timeout:30_000});
const bootstrap = `
import {readFileSync} from 'node:fs';
if (process.env.APP_MODE !== 'fixture' || process.env.DEPLOY_ENV !== 'development') throw Error('Development fixture required');
const url = new URL('postgresql://trading@db:5432/${database}');
url.password = readFileSync(process.env.DB_PASSWORD_FILE, 'utf8').trim();
process.env.TEST_EXTERNAL_DATABASE_URL = url.href;
`;
const preload = 'data:text/javascript;base64,' + Buffer.from(bootstrap).toString('base64');
// Include new DB suites even though the host-side npm test skips them. Preserve
// the existing comparison and graph checks in the Linux production image too.
// Some suites receive the DB condition indirectly from support/ontology.ts.
const files = readdirSync(testDir).filter(file => file.endsWith('.test.ts') &&
  (file.startsWith('comparison-') ||
    /TEST_EXTERNAL_DATABASE_URL|\bsupport\/ontology\.ts\b/.test(readFileSync(join(testDir, file), 'utf8')))).sort();
assert.ok(files.includes('gurus.test.ts') && files.includes('mandate-orders.test.ts') && files.includes('graph-api.test.ts'));
console.log('Isolated store test files:', files.length);
const args = ['compose','-p',project,'run','--rm','--no-deps','--pull','never','-T',
  '--volume',testDir + ':/app/test:ro','app','node','--import',preload,'--test',
  '--test-concurrency=2',
  ...files.map(file => 'test/' + file)];
manage('createdb');
try {
  const child = spawnSync('docker', args, {stdio:'inherit',timeout:240_000});
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  manage('dropdb');
}
