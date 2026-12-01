/**
 * The opt-in update check: asks GitHub for the newest published release of Oakqueill and reports it when it is newer
 * than this copy. Nothing is downloaded or installed; the user gets a link to the release page. The request carries no
 * identifying data (a generic User-Agent, no cookies), and it is made only when the user has turned the check on in
 * Settings, at most once a day, or when they press "Check now".
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const RELEASES_API = 'https://api.github.com/repos/imexotoo-commits/DocEdit/releases/latest';
/** Only release pages of this repository are offered as links. */
export const RELEASES_PAGE = 'https://github.com/imexotoo-commits/DocEdit/releases/';
export const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

export interface UpdateInfo { version: string; url: string; name: string }
export type CheckResult = { ok: true; update: UpdateInfo | null } | { ok: false; message: string };
type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** "v1.2.10" → [1, 2, 10]; pre-release parts ("-beta") are ignored; null when it is not a version. */
export function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Positive when a is newer than b. Unparseable versions never count as newer. */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** Asks GitHub for the latest release; an update only when it is newer, published, and links to this repository. */
export async function checkForUpdate(current: string, fetchImpl: Fetch = fetch as unknown as Fetch, api = RELEASES_API): Promise<CheckResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  try {
    const res = await fetchImpl(api, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Oakqueill-update-check' }, signal: abort.signal });
    if (res.status === 404) return { ok: true, update: null }; // no published release yet
    if (!res.ok) return { ok: false, message: `GitHub answered ${res.status}.` };
    const r = (await res.json()) as { tag_name?: unknown; html_url?: unknown; name?: unknown; draft?: unknown; prerelease?: unknown };
    if (typeof r.tag_name !== 'string' || typeof r.html_url !== 'string' || r.draft === true || r.prerelease === true) return { ok: true, update: null };
    if (!r.html_url.startsWith(RELEASES_PAGE)) return { ok: true, update: null };
    if (compareVersions(r.tag_name, current) <= 0) return { ok: true, update: null };
    const version = r.tag_name.replace(/^v/, '');
    return { ok: true, update: { version, url: r.html_url, name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 120) : `Oakqueill ${version}` } };
  } catch (e) {
    return { ok: false, message: abort.signal.aborted ? 'The check timed out.' : `The check failed: ${e instanceof Error ? e.message : String(e)}` };
  } finally { clearTimeout(timer); }
}

/** When the last automatic check ran (kept in update-check.json in the profile folder). */
export class UpdateClock {
  constructor(private readonly file: string) {}
  last(): number {
    try { const v = Number(JSON.parse(readFileSync(this.file, 'utf8')).lastCheck); return Number.isFinite(v) ? v : 0; } catch { return 0; }
  }
  record(now = Date.now()): void {
    try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify({ lastCheck: now })); } catch { /* next start checks again */ }
  }
  /** An automatic check is due: the setting is on and a day has passed. */
  due(enabled: boolean, now = Date.now()): boolean { return enabled && now - this.last() >= CHECK_EVERY_MS; }
}
