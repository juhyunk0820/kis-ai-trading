import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formula, linkOutcomes, scoreOutcomes, validateResults, type EvaluationResult } from './evaluation.ts';
import type { EvaluationInput } from './evaluation-types.ts';

// Sort object keys only for hashing. The evaluator receives the original JSON order.
function digest(value: unknown): string {
  const json = JSON.stringify(value, (_key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) throw Error('Invalid evaluation number');
    if (item && typeof item === 'object' && !Array.isArray(item))
      return Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]]));
    return item;
  });
  return createHash('sha256').update(json).digest('hex');
}

function timestamp(asOf: string) {
  const date = new Date(asOf);
  if (typeof asOf !== 'string' || !Number.isFinite(+date) || !/^\d{4}-/.test(asOf) ||
      (date.toISOString() !== asOf && date.toISOString().replace('.000Z', 'Z') !== asOf))
    throw Error('Expected a UTC evaluation cutoff');
  return date.toISOString().replace(/\D/g, '');
}

function fingerprint(input: EvaluationInput) {
  if (input.schema !== 1 || !['fixture','paper','live'].includes(input.mode) ||
      ![input.runs, input.orders, input.prices, input.calendar?.US, input.calendar?.KR].every(Array.isArray) ||
      !input.portfolio || !input.other) throw Error('Invalid evaluation input');
  timestamp(input.asOf);
  return digest({ formula, input });
}

async function read<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(join(path, 'record.json'), 'utf8'));
}

// A non-empty directory cannot be replaced by another directory. Rename within
// one parent makes the record visible only after the file has been flushed, and
// concurrent writers either observe identical content or report a conflict.
async function writeOnce(path: string, value: unknown) {
  const bytes = JSON.stringify(value);
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(parent, '.pending-'));
  const file = join(temp, 'record.json');
  try {
    await writeFile(file, bytes, { mode: 0o600, flush: true });
    await rename(temp, path);
  } catch (error) {
    await unlink(file).catch(() => {});
    await rmdir(temp).catch(() => {});
    const existing = await read(path).catch(() => { throw error; });
    if (digest(existing) !== digest(JSON.parse(bytes)))
      throw Error('Conflicting evaluation record');
  }
}

async function publishedKeys(directory: string) {
  const entries = await readdir(join(directory, 'published')).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  return entries.filter(name => /^\d{17}$/.test(name)).sort();
}

type Publication = { revision: string; result: EvaluationResult; checksum: string };

async function checkedPublication(directory: string, key: string, mode: string) {
  const { revision, result, checksum } = await read<Publication>(join(directory, 'published', key));
  if (!/^[0-9a-f]{64}$/.test(revision) || timestamp(result.asOf) !== key ||
      result.mode !== mode || digest({ revision, result }) !== checksum)
    throw Error('Damaged evaluation publication');
  return { revision, result };
}

// Strict reads for the offline pipeline and for writer-side duplicate detection.
export async function readEvaluation(directory: string) {
  const key = (await publishedKeys(directory)).at(-1);
  return key ? checkedPublication(directory, key, await read<string>(join(directory, 'mode'))) : null;
}

// One cached, verified immutable publication per server. Recheck the mode binding
// and file metadata on each poll, but only parse and checksum new/changed bytes.
export function publicationReader(directory: string, mode: EvaluationInput['mode']) {
  let cached: { stamp: string; value: Awaited<ReturnType<typeof checkedPublication>> } | undefined;
  return async () => {
    const keys = await publishedKeys(directory);
    if (!keys.length) return null;
    if (await read(join(directory,'mode')) !== mode) throw Error('Wrong evaluation store');
    for (let i=keys.length-1; i>=0; i--) {
      const key = keys[i];
      try {
        const file = await stat(join(directory,'published',key,'record.json'), { bigint: true });
        const stamp = [key,file.ino,file.size,file.ctimeNs,file.mtimeNs].join('/');
        if (cached?.stamp !== stamp) cached = { stamp, value: await checkedPublication(directory,key,mode) };
        return { ...cached.value, stale: i !== keys.length-1 };
      } catch {
        // Never serve unchecked bytes. An interrupted/corrupt newest record does
        // not invalidate earlier complete publications from this same store.
      }
    }
    return null;
  };
}

// The application retains validated results only. The latest completed cutoff
// always wins, even if an older run finishes between the check and the rename.
export async function publishEvaluation(directory: string, input: EvaluationInput, result: EvaluationResult,
  options: { skipUnchanged?: boolean } = {}): Promise<string> {
  const revision = fingerprint(input);
  validateResults(input, result);
  const key = timestamp(input.asOf);
  await writeOnce(join(directory, 'mode'), input.mode);
  const newest = (await publishedKeys(directory)).at(-1);
  // A scheduled late-data check may only change the query time. Keep the
  // original immutable cutoff and revision. Explicit CLI snapshots stay exact.
  if (options.skipUnchanged && newest && newest < key) {
    const old = await checkedPublication(directory, newest, input.mode).catch(() => null);
    if (old && digest({ ...old.result, asOf: null }) === digest({ ...result, asOf: null })) return old.revision;
  }
  const publication = { revision, result: structuredClone(result), checksum: digest({ revision, result }) };
  const path = join(directory, 'published', key);
  if (newest && newest > key) {
    const previous = await read<Publication>(path).catch(() => null);
    if (!previous || digest(previous) !== digest(publication)) throw Error('Stale evaluation cutoff');
    return revision;
  }
  await writeOnce(path, publication);
  return revision;
}

// Only the offline CLI keeps intermediates. Neither filenames nor task arguments
// contain account data. A stage can resume only with its original input and formula.
type Artifacts = {
  input: EvaluationInput;
  linked: ReturnType<typeof linkOutcomes>;
  result: EvaluationResult;
  validated: string;
};
function artifacts(directory: string, revision: string) {
  if (!/^[0-9a-f]{64}$/.test(revision)) throw Error('Invalid evaluation revision');
  const root = join(directory, 'runs', revision);
  return {
    async save<K extends keyof Artifacts>(key: K, data: Artifacts[K]) {
      await writeOnce(join(root, key), { data, checksum: digest({ revision, key, data }) });
    },
    async load<K extends keyof Artifacts>(key: K): Promise<Artifacts[K]> {
      const { data, checksum } = await read<{ data: Artifacts[K]; checksum: string }>(join(root, key));
      if (digest({ revision, key, data }) !== checksum) throw Error('Damaged evaluation stage');
      return data;
    },
  };
}

export async function freezeInputs(directory: string, input: EvaluationInput) {
  input = structuredClone(input);
  const revision = fingerprint(input);
  await writeOnce(join(directory, 'mode'), input.mode);
  await artifacts(directory, revision).save('input', input);
  return revision;
}

export async function advanceEvaluation(directory: string, revision: string, stage: string) {
  const run = artifacts(directory, revision);
  const input = await run.load('input');
  if (fingerprint(input) !== revision || input.mode !== await read(join(directory, 'mode')))
    throw Error('Evaluation input or formula changed');
  switch (stage) {
    case 'link_outcomes':
      return run.save('linked', linkOutcomes(input));
    case 'score_horizons':
      return run.save('result', scoreOutcomes(input, await run.load('linked')));
    case 'validate_results': {
      const result = await run.load('result');
      validateResults(input, result);
      return run.save('validated', digest(result));
    }
    case 'publish_revision': {
      const result = await run.load('result');
      if (await run.load('validated') !== digest(result)) throw Error('Missing evaluation validation');
      await publishEvaluation(directory, input, result);
      return;
    }
    default:
      throw Error('Unknown evaluation stage');
  }
}
