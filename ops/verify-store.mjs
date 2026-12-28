// Run the SQL migration and order-projection tests against the current development fixture only.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const project = process.argv[2];
assert.match(project ?? '', /^(?:kis-ci-[0-9]+-[0-9]+|kis-ai-development-fixture)$/);
assert.equal(process.env.APP_MODE, 'fixture');
assert.equal(process.env.DEPLOY_ENV, 'development');
const testDir = fileURLToPath(new URL('../test', import.meta.url));
const bootstrap = `
import {readFileSync} from 'node:fs';
if (process.env.APP_MODE !== 'fixture' || process.env.DEPLOY_ENV !== 'development') throw Error('Development fixture required');
const url = new URL('postgresql://trading@db:5432/trading');
url.password = readFileSync(process.env.DB_PASSWORD_FILE, 'utf8').trim();
process.env.TEST_EXTERNAL_DATABASE_URL = url.href;
`;
const preload = 'data:text/javascript;base64,' + Buffer.from(bootstrap).toString('base64');
const child = spawnSync('docker', ['compose','-p',project,'run','--rm','--no-deps','--pull','never','-T',
  '--volume',testDir + ':/app/test:ro','app','node','--import',preload,'--test',
  '--test-concurrency=2',
  'test/kis-external.test.ts','test/kis-projection.test.ts','test/daily-report.test.ts','test/strategy-settings.test.ts','test/archive.test.ts','test/chat-threads.test.ts','test/chat-batch.test.ts','test/chart.test.ts',
  'test/knowledge.test.ts','test/ax-supervisor.test.ts','test/tracing.test.ts','test/mcp.test.ts','test/semantic.test.ts',
  'test/market-tape.test.ts','test/scorecards.test.ts','test/us-buying-power.test.ts','test/execution-progress.test.ts',
  'test/backup.test.ts','test/dispatch.test.ts','test/nav-api.test.ts','test/evaluation-receipt.test.ts',
  'test/comparison-*.test.ts','test/graph-anchor.test.ts','test/graph-comparison.test.ts',
  'test/graph-facts.test.ts','test/ontology-evaluation.test.ts','test/oversight.test.ts'], {stdio:'inherit',timeout:240_000});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
