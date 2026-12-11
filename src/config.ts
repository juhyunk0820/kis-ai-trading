import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { KisCredentials } from './kis/types.ts';

export type Mode = 'fixture' | 'paper' | 'live';
export type Secrets = { kis?: KisCredentials; openai?: { apiKey: string; model: string }; dart?: { apiKey: string }; sec?: { userAgent: string };
  /** Cloudflare R2 (S3 compatible) for nightly DB backups and old AI call bodies. See src/object-store.ts. */
  r2?: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string } };
const selected = process.env.APP_MODE ?? 'fixture';
if (!['fixture', 'paper', 'live'].includes(selected)) throw new Error('Unknown APP_MODE');
export const mode = selected as Mode;
export const production = process.env.DEPLOY_ENV === 'production';
export const demoEnabled = mode === 'fixture' && !production;
export const dataDir = process.env.DATA_DIR ?? '.state';
export const port = Number(process.env.PORT ?? 8080);
export async function credentials(): Promise<Secrets> {
  if (mode === 'fixture') return {};
  try {
    const raw = JSON.parse(await readFile(join(dataDir, 'credentials.json'), 'utf8'));
    if (raw.mode !== mode) return {};
    return raw as Secrets;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('자격 파일을 읽을 수 없습니다. 홈 서버의 설정과 환경을 확인하세요.');
  }
}
export async function ownerPassword(): Promise<string | null> {
  const file = process.env.OWNER_PASSWORD_FILE;
  if (!file) return null;
  try {
    return (await readFile(file, 'utf8')).trim() || null;
  } catch {
    return null;
  }
}
/** SEC asks automated clients for a name and contact. Registered with ops/Register-Credentials.ps1 -Provider SEC, or SEC_USER_AGENT. */
export function secAgentOf(secrets: Secrets): string | null {
  const v = (typeof secrets.sec?.userAgent === 'string' ? secrets.sec.userAgent.trim() : '') || process.env.SEC_USER_AGENT?.trim() || '';
  return v || null;
}
