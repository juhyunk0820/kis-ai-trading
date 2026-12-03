// Install a locally reviewed exchange calendar, or validate it without touching runtime data.
import { readFile, rename, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readMarketCalendar } from '../src/market-calendar.ts';

const [candidate, targetData] = process.argv.slice(2);
if (!candidate) throw Error('Usage: node ops/refresh-calendar.mjs reviewed-sessions.json [instance-data-directory]');
const text = await readFile(candidate, 'utf8');
const schedule = readMarketCalendar(text);
if (targetData) {
  const target = join(targetData, 'market-sessions.json');
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, text, {flag: 'wx', mode: 0o600});
    await rename(temporary, target);
  } finally {
    await rm(temporary, {force: true});
  }
}
console.log('Reviewed calendar ' + schedule.reviewedOn + '; KR through ' + schedule.KR.through + ', US through ' + schedule.US.through);
