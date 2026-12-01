import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECK_EVERY_MS, RELEASES_API, UpdateClock, checkForUpdate, compareVersions } from '../src/main/updates.js';
import { DEFAULT_SETTINGS } from '../src/shared/settings.js';

const reply = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const release = (tag: string, extra: Record<string, unknown> = {}) => ({ tag_name: tag, name: `Oakqueill ${tag}`, html_url: `https://github.com/imexotoo-commits/DocEdit/releases/tag/${tag}`, draft: false, prerelease: false, ...extra });

describe('update check', () => {
  it('is off unless the user turns it on', () => {
    expect(DEFAULT_SETTINGS.checkUpdates).toBe(false);
  });

  it('compares versions numerically', () => {
    expect(compareVersions('v0.10.0', '0.9.5')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('v1.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('nonsense', '0.1.0')).toBe(0);
  });

  it('reports a newer release with its page, and nothing for the same or an older one', async () => {
    const newer = await checkForUpdate('0.1.0', reply(200, release('v0.2.0')));
    expect(newer).toEqual({ ok: true, update: { version: '0.2.0', name: 'Oakqueill v0.2.0', url: 'https://github.com/imexotoo-commits/DocEdit/releases/tag/v0.2.0' } });
    expect(await checkForUpdate('0.2.0', reply(200, release('v0.2.0')))).toEqual({ ok: true, update: null });
    expect(await checkForUpdate('0.3.0', reply(200, release('v0.2.0')))).toEqual({ ok: true, update: null });
  });

  it('ignores drafts, pre-releases, links elsewhere, and no release at all', async () => {
    expect((await checkForUpdate('0.1.0', reply(200, release('v9.0.0', { draft: true }))) as { update: unknown }).update).toBeNull();
    expect((await checkForUpdate('0.1.0', reply(200, release('v9.0.0', { prerelease: true }))) as { update: unknown }).update).toBeNull();
    expect((await checkForUpdate('0.1.0', reply(200, release('v9.0.0', { html_url: 'https://evil.example/download' }))) as { update: unknown }).update).toBeNull();
    expect(await checkForUpdate('0.1.0', reply(404, {}))).toEqual({ ok: true, update: null });
    expect((await checkForUpdate('0.1.0', reply(500, {}))).ok).toBe(false);
  });

  it('asks only GitHub, with a generic User-Agent and nothing identifying', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    await checkForUpdate('0.1.0', async (url, init) => { seen.push({ url, headers: init.headers }); return { ok: true, status: 200, json: async () => release('v0.1.0') }; });
    expect(seen).toEqual([{ url: RELEASES_API, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Oakqueill-update-check' } }]);
  });

  it('checks automatically only when turned on, and at most once a day', () => {
    const dir = mkdtempSync(join(tmpdir(), 'oakq-upd-'));
    try {
      const clock = new UpdateClock(join(dir, 'update-check.json'));
      expect(clock.due(false)).toBe(false);
      expect(clock.due(true)).toBe(true);
      clock.record(1_000_000);
      expect(clock.due(true, 1_000_000 + CHECK_EVERY_MS - 1)).toBe(false);
      expect(clock.due(true, 1_000_000 + CHECK_EVERY_MS)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
