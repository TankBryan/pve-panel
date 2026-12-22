import '../support/unit-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createUpdateChecker } from '../../src/version.js';

const FORK = 'TankBryan/pve-panel';
const RUNNING = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const manifest = { version: '1.17.0', repository: { url: `git+https://github.com/${FORK}.git` } };
const env = { PANEL_VERSION: '1.17.0-dev.aaaaaaa', PANEL_COMMIT: RUNNING };

const run = (sha, extra = {}) => ({
  head_sha: sha, head_branch: 'main', event: 'push', conclusion: 'success', updated_at: '2026-12-22T20:45:00Z', ...extra,
});

/** A GitHub that answers from a description; records every URL asked. */
function github({ runs = [run(RUNNING)], compare = 'ahead', upstream = '1.17.0', published = '1.17.0', fail = {} } = {}) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push(url);
    assert.equal(options.method, undefined, 'only reads');
    const answer = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
    for (const [part, status] of Object.entries(fail)) if (url.includes(part)) return answer({}, status);
    if (url.includes('/actions/workflows/')) return answer({ workflow_runs: runs });
    if (url.includes('/compare/')) {
      return answer({ status: compare, ahead_by: 1, commits: [{ sha: NEWER, commit: { message: 'My change\n\nDetails' } }] });
    }
    if (url.includes('/contents/package.json')) {
      return answer({ content: Buffer.from(JSON.stringify({ version: published })).toString('base64') });
    }
    if (url.includes('/releases/latest')) {
      return answer({ tag_name: `v${upstream}`, html_url: 'https://example.test/release', published_at: '2026-12-01T00:00:00Z' });
    }
    throw new Error(`unexpected request ${url}`);
  };
  return { fetch, calls };
}

const check = (options, extraEnv = {}) => {
  const gh = github(options);
  return { gh, ...createUpdateChecker({ env: { ...env, ...extraEnv }, manifest, fetch: gh.fetch }) };
};

test('the shipped package.json points at the fork', () => {
  const real = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const { versionInfo } = createUpdateChecker({ env: { PANEL_COMMIT: RUNNING }, manifest: real });
  assert.equal(versionInfo.repoUrl, `https://github.com/${FORK}`);
  assert.equal(versionInfo.commitUrl, `https://github.com/${FORK}/commit/${RUNNING}`);
});

test('a newer published image is an update, with its commits', async () => {
  const { gh, updateStatus } = check({ runs: [run(NEWER)] });
  const u = await updateStatus();
  assert.equal(u.mode, 'fork');
  assert.equal(u.updateAvailable, true);
  assert.equal(u.latest.commit, NEWER);
  assert.equal(u.latest.version, '1.17.0-dev.bbbbbbb');
  assert.deepEqual(u.latest.commits.map((c) => c.title), ['My change']);
  assert.equal(u.latest.url, `https://github.com/${FORK}/compare/${RUNNING}...${NEWER}`);
  assert.equal(u.image, 'ghcr.io/tankbryan/pve-panel:revonexa');
  assert.ok(gh.calls.some((c) => c.includes(`/repos/${FORK}/actions/workflows/docker-publish.yml/runs?branch=main&status=success`)));
  assert.ok(gh.calls.some((c) => c.endsWith('/repos/sebastianflint/pve-panel/releases/latest')));
});

test('running the published commit is up to date, without comparing', async () => {
  const { gh, updateStatus } = check();
  const u = await updateStatus();
  assert.equal(u.updateAvailable, false);
  assert.equal(u.upToDate, true);
  assert.equal(u.upstream.status, 'integrated');
  assert.ok(!gh.calls.some((c) => c.includes('/compare/')));
});

test('builds that are running, failed, cancelled or for pull requests are no update', async () => {
  const unpublished = [
    run(NEWER, { conclusion: null }),
    run(NEWER, { conclusion: 'failure' }),
    run(NEWER, { conclusion: 'cancelled' }),
    run(NEWER, { event: 'pull_request' }),
    run(NEWER, { head_branch: 'v1.18.0' }),
  ];
  const u = await check({ runs: [...unpublished, run(RUNNING)] }).updateStatus();
  assert.equal(u.updateAvailable, false);
  assert.equal(u.upToDate, true);
  const none = await check({ runs: unpublished }).updateStatus();
  assert.equal(none.updateAvailable, false);
  assert.equal(none.upToDate, false);
});

test('a published commit that is older or unrelated is no update', async () => {
  for (const compare of ['behind', 'diverged']) {
    const u = await check({ runs: [run(NEWER)], compare }).updateStatus();
    assert.equal(u.updateAvailable, false, compare);
  }
  const unknown = await check({ runs: [run(NEWER)], fail: { '/compare/': 404 } }).updateStatus();
  assert.equal(unknown.updateAvailable, false);
  assert.match(unknown.reason, /not in TankBryan/);
});

test('an upstream release is kept apart from the fork update', async () => {
  const pending = await check({ upstream: '1.18.0' }).updateStatus();
  assert.equal(pending.updateAvailable, false);
  assert.equal(pending.upstream.status, 'pending');

  const inUpdate = await check({ upstream: '1.18.0', runs: [run(NEWER)], published: '1.18.0' }).updateStatus();
  assert.equal(inUpdate.upstream.status, 'in-update');

  const both = await check({ upstream: '1.19.0', runs: [run(NEWER)], published: '1.18.0' }).updateStatus();
  assert.equal(both.updateAvailable, true);
  assert.equal(both.upstream.status, 'pending');

  const unknown = await check({ upstream: '1.18.0', runs: [run(NEWER)], fail: { '/contents/': 500 } }).updateStatus();
  assert.equal(unknown.upstream.status, 'unknown');
});

test('one failing check does not hide the other; nothing throws', async () => {
  const noRuns = await check({ upstream: '1.18.0', fail: { '/actions/': 403 } }).updateStatus();
  assert.equal(noRuns.checked, false);
  assert.match(noRuns.reason, /403/);
  assert.equal(noRuns.upstream.status, 'unknown');

  const noUpstream = await check({ runs: [run(NEWER)], fail: { '/releases/': 500 } }).updateStatus();
  assert.equal(noUpstream.updateAvailable, true);
  assert.equal(noUpstream.upstream.checked, false);

  const offline = createUpdateChecker({ env, manifest, fetch: async () => { throw new Error('offline'); } });
  assert.match((await offline.updateStatus()).reason, /not reachable/);
});

test('from source there is no commit to compare, but upstream is still checked', async () => {
  const { updateStatus } = check({ upstream: '1.18.0' }, { PANEL_COMMIT: 'unknown', PANEL_VERSION: 'dev' });
  const u = await updateStatus();
  assert.equal(u.checked, false);
  assert.equal(u.updateAvailable, false);
  assert.equal(u.upstream.latest.version, '1.18.0');
});

test('results are cached for six hours; force asks again', async () => {
  let time = Date.parse('2026-12-22T00:00:00Z');
  const gh = github();
  const { updateStatus } = createUpdateChecker({ env, manifest, fetch: gh.fetch, now: () => time });
  const first = await updateStatus();
  const asked = gh.calls.length;
  time += 6 * 3600 * 1000 - 1;
  assert.equal(await updateStatus(), first);
  assert.equal(gh.calls.length, asked);
  await updateStatus({ force: true });
  assert.equal(gh.calls.length, asked * 2);
  time += 6 * 3600 * 1000;
  await updateStatus();
  assert.equal(gh.calls.length, asked * 3);
});

test('the original repository still checks releases only', async () => {
  const gh = github({ upstream: '1.17.0' });
  const { updateStatus } = createUpdateChecker({
    env: { ...env, PANEL_REPO_URL: 'https://github.com/sebastianflint/pve-panel' }, manifest, fetch: gh.fetch,
  });
  const u = await updateStatus();
  assert.equal(u.mode, 'release');
  assert.equal(u.updateAvailable, true, 'a dev build of 1.17.0 is offered release 1.17.0, as before');
  assert.equal(u.upstream, undefined);
  assert.equal(gh.calls.length, 1);
});

test('UPDATE_CHECK and UPDATE_CHECK_URL keep working', async () => {
  const off = check({}, { UPDATE_CHECK: 'false' });
  assert.deepEqual(await off.updateStatus({ force: true }), { checked: false, reason: 'disabled' });
  assert.equal(off.gh.calls.length, 0);

  const mirror = check({}, { UPDATE_CHECK_URL: 'https://mirror.test/releases/latest' });
  await mirror.updateStatus();
  assert.ok(mirror.gh.calls.includes('https://mirror.test/releases/latest'));
});
