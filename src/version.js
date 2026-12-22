// Which version is running, and is there a newer one?
//
// The version is stamped into the image at build time by the GitHub workflow
// (build args -> PANEL_VERSION, PANEL_COMMIT, PANEL_BUILD_DATE). Without them
// (running from source) it falls back to package.json + "-dev".
//
// The update check has two modes, chosen by the repository the panel comes from
// (PANEL_REPO_URL, else "repository" in package.json):
//   "release"  the original project: is there a newer GitHub release?
//   "fork"     this fork (RevoNexa): has the Docker workflow successfully
//              published a newer image from main? Upstream releases are checked
//              separately, as information only.
// It only reads from the GitHub API and never installs anything.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const FORK_NAME = 'RevoNexa';
const UPSTREAM_PATH = 'sebastianflint/pve-panel';
const PUBLISH_BRANCH = 'main';
const PUBLISH_WORKFLOW = 'docker-publish.yml';
const IMAGE_TAG = 'revonexa';
const CHECK_EVERY = 6 * 3600 * 1000;
const API = 'https://api.github.com/repos';

/** "1.10.2" > "1.9.9"; pre-release/dev suffixes are compared by their base version. */
export function compareVersions(a, b) {
  const parse = (v) => String(v).replace(/^v/, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i += 1) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1;
  }
  return 0;
}

function describeBuild(env, manifest) {
  const repoUrl = (env.PANEL_REPO_URL
    || String(manifest.repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '')).replace(/\/+$/, '');
  const repoPath = /github\.com\/([^/]+\/[^/]+)/.exec(repoUrl)?.[1].replace(/\.git$/, '') ?? null;
  const stamped = !!env.PANEL_VERSION && env.PANEL_VERSION !== 'dev';
  const commit = env.PANEL_COMMIT && env.PANEL_COMMIT !== 'unknown' ? env.PANEL_COMMIT : null;
  return {
    repoPath,
    info: {
      version: stamped ? env.PANEL_VERSION : `${manifest.version}-dev`,
      isRelease: stamped && /^\d+\.\d+\.\d+$/.test(env.PANEL_VERSION),
      commit,
      buildDate: env.PANEL_BUILD_DATE || null,
      repoUrl: repoUrl || null,
      commitUrl: repoUrl && commit ? `${repoUrl}/commit/${commit}` : null,
      releaseUrl: repoUrl && stamped ? `${repoUrl}/releases/tag/v${env.PANEL_VERSION}` : null,
      node: process.version,
      startedAt: new Date().toISOString(),
    },
  };
}

/** The checker for one environment; the arguments exist so tests can replace them. */
export function createUpdateChecker({ env = process.env, manifest = pkg, fetch = globalThis.fetch, now = Date.now } = {}) {
  const { repoPath, info } = describeBuild(env, manifest);
  const fork = !!repoPath && repoPath.toLowerCase() !== UPSTREAM_PATH;
  const enabled = env.UPDATE_CHECK !== 'false' && !!repoPath;
  // UPDATE_CHECK_URL replaces the "latest release" request (on a fork: upstream's).
  const releaseUrl = env.UPDATE_CHECK_URL || `${API}/${fork ? UPSTREAM_PATH : repoPath}/releases/latest`;
  let cache = { at: 0, result: null };

  /** GET a GitHub API URL; throws an Error whose message is fit to be shown. */
  async function get(url) {
    let res;
    try {
      res = await fetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'pve-panel-update-check' },
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      throw new Error(`GitHub not reachable (${err.name === 'TimeoutError' ? 'timeout' : err.message})`);
    }
    if (!res.ok) throw Object.assign(new Error(`GitHub answered ${res.status}`), { status: res.status });
    try {
      return await res.json();
    } catch {
      throw new Error('GitHub sent an unreadable answer');
    }
  }

  async function latestRelease() {
    try {
      const r = await get(releaseUrl);
      const version = String(r.tag_name ?? '').replace(/^v/, '');
      return { checked: true, latest: { version, url: r.html_url, publishedAt: r.published_at, name: r.name || `v${version}` } };
    } catch (err) {
      if (err.status === 404) return { checked: true, latest: null, reason: 'no releases published yet (or the repository is private)' };
      return { checked: false, reason: err.message };
    }
  }

  async function releaseStatus() {
    const r = await latestRelease();
    if (!r.latest) return { mode: 'release', ...r };
    const cmp = compareVersions(r.latest.version, info.version);
    // a dev build of 1.2.0 is "not newer" than release 1.2.0: offer the release
    return { mode: 'release', ...r, updateAvailable: cmp > 0 || (cmp === 0 && !info.isRelease) };
  }

  /** package.json version at a commit of the fork, or null. */
  async function versionAt(sha) {
    try {
      const file = await get(`${API}/${repoPath}/contents/package.json?ref=${sha}`);
      return JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')).version || null;
    } catch {
      return null;
    }
  }

  /**
   * The newest image published from main, compared with the running commit.
   * Only successful workflow runs count: a build that is still running or has
   * failed has published nothing.
   */
  async function imageStatus() {
    const base = {
      mode: 'fork', name: FORK_NAME, image: `ghcr.io/${repoPath.toLowerCase()}:${IMAGE_TAG}`,
      updateAvailable: false, upToDate: false, latest: null, baseVersion: null,
    };
    if (!info.commit) return { ...base, checked: false, reason: 'no commit stamped into this build (running from source?)' };
    try {
      const { workflow_runs: runs = [] } = await get(
        `${API}/${repoPath}/actions/workflows/${PUBLISH_WORKFLOW}/runs?branch=${PUBLISH_BRANCH}&status=success&per_page=20`,
      );
      // Pull request runs only build; they never publish.
      const run = runs.find((r) => r.conclusion === 'success' && r.head_branch === PUBLISH_BRANCH
        && (r.event === 'push' || r.event === 'workflow_dispatch'));
      if (!run) return { ...base, checked: true, reason: `no image has been published from ${PUBLISH_BRANCH} yet` };

      const sha = run.head_sha;
      const latest = {
        version: info.version, commit: sha, url: `${info.repoUrl}/commit/${sha}`,
        publishedAt: run.updated_at, name: `${FORK_NAME} ${sha.slice(0, 7)}`, commits: [], commitCount: 0,
      };
      const same = sha.startsWith(info.commit);
      let diff = { status: 'identical' };
      if (!same) {
        try {
          diff = await get(`${API}/${repoPath}/compare/${info.commit}...${sha}`);
        } catch (err) {
          if (err.status !== 404) throw err;
          return { ...base, checked: true, latest: null, reason: `the running commit is not in ${repoPath}` };
        }
      }
      if (diff.status === 'identical' || diff.status === 'behind') {
        return { ...base, checked: true, upToDate: true, latest, baseVersion: info.version };
      }
      if (diff.status !== 'ahead') {
        return { ...base, checked: true, reason: `the running commit is not part of ${PUBLISH_BRANCH}` };
      }
      const baseVersion = await versionAt(sha);
      latest.version = baseVersion ? `${baseVersion}-dev.${sha.slice(0, 7)}` : sha.slice(0, 7);
      latest.url = `${info.repoUrl}/compare/${info.commit}...${sha}`;
      latest.commitCount = diff.ahead_by;
      // GitHub lists oldest first
      latest.commits = (diff.commits ?? []).slice(-10).reverse().map((c) => ({
        sha: c.sha, title: String(c.commit?.message ?? '').split('\n')[0], url: `${info.repoUrl}/commit/${c.sha}`,
      }));
      return { ...base, checked: true, updateAvailable: true, latest, baseVersion };
    } catch (err) {
      return { ...base, checked: false, reason: err.message };
    }
  }

  /**
   * Where a newer upstream release stands: "integrated" (the running version has
   * it), "in-update" (the published image has it), "pending" (not merged and
   * published yet) or "unknown" (couldn't read the published image).
   */
  function upstreamStatus(release, image) {
    const upstream = { repo: UPSTREAM_PATH, ...release };
    if (!release.latest) return upstream;
    const has = (version) => compareVersions(release.latest.version, version) <= 0;
    if (has(info.version)) upstream.status = 'integrated';
    else if (image.baseVersion) upstream.status = has(image.baseVersion) ? 'in-update' : 'pending';
    else upstream.status = 'unknown';
    return upstream;
  }

  async function forkStatus() {
    const [image, release] = await Promise.all([imageStatus(), latestRelease()]);
    const { baseVersion, ...status } = image;
    return { ...status, upstream: upstreamStatus(release, image) };
  }

  /**
   * Cached for 6 hours. Never throws: returns { checked:false, reason } when
   * disabled or GitHub can't be reached.
   */
  async function updateStatus({ force = false } = {}) {
    if (!enabled) return { checked: false, reason: env.UPDATE_CHECK === 'false' ? 'disabled' : 'no repository' };
    if (!force && cache.result && now() - cache.at < CHECK_EVERY) return cache.result;
    const result = fork ? await forkStatus() : await releaseStatus();
    cache = { at: now(), result: { ...result, checkedAt: new Date(now()).toISOString() } };
    return cache.result;
  }

  return { versionInfo: info, updateStatus };
}

export const { versionInfo, updateStatus } = createUpdateChecker();
