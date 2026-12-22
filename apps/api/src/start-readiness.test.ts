import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Repo, ScmProvider, Ticket, TicketProvider } from '@asf/shared';
import { startReadiness, pickRepo, previewRepo, repoOnHost, skippedAs } from './start-readiness.js';
import { MockScmProvider } from './providers/scm/mock.js';
import { MockTicketProvider } from './providers/tickets/mock.js';
import { ScmSet } from './providers/scm/set.js';

const repo = (p: string): Repo => ({ id: p, path: p, url: `https://x/${p}`, defaultBranch: 'main', cloneUrl: `https://x/${p}.git` });
function scm(opts: { ok?: boolean; reason?: string; repos?: Repo[]; getRepo?: (id: string) => Repo }): ScmProvider {
  return {
    kind: 'github',
    preflight: async () => (opts.ok === false ? { ok: false, reason: opts.reason ?? 'bad token' } : { ok: true, identity: 'me' }),
    searchRepos: async () => opts.repos ?? [],
    getRepo: async (id: string) => { if (opts.getRepo) return opts.getRepo(id); throw new Error('404'); },
  } as unknown as ScmProvider;
}
const ticket = { id: 't1', key: 'T-1' } as Ticket;
const tickets = (suggested: string | null = null) => ({ suggestedRepo: () => suggested }) as unknown as TicketProvider;

test('nothing can start while source control is not connected; the reason names the fix', async () => {
  const r = await startReadiness(scm({ ok: false, reason: 'GITHUB_TOKEN is empty' }));
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.code, 'scm_not_connected');
  assert.match(r.reason, /GITHUB_TOKEN is empty/);
  assert.equal(r.link, '/settings#code');
});

test('a connected source control with no repository chosen still blocks starting', async () => {
  const r = await startReadiness(scm({ repos: [] }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'no_repos');
});

test('the mock SCM with no MOCK_REPO_PATH is not a repository: a fresh install cannot start', async () => {
  const r = await startReadiness(new MockScmProvider(''));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'scm_not_connected');
  assert.equal((await startReadiness(new MockScmProvider('/some/repo.git'))).ok, true, 'a configured practice repo is reachable');
});

test('pickRepo: the requested repo wins; unknown ones are refused, not guessed', async () => {
  const repos = [repo('a/one'), repo('a/two')];
  const got = await pickRepo({ tickets: tickets(), scm: scm({ repos }) }, ticket, repos, 'a/two');
  assert.ok(got.ok && got.repo.id === 'a/two');
  const bad = await pickRepo({ tickets: tickets(), scm: scm({ repos }) }, ticket, repos, 'a/nope');
  assert.ok(!bad.ok && bad.code === 'repo_not_found');
});

test('pickRepo: else the ticket\'s own repo, else the only one; several and no hint is refused', async () => {
  const repos = [repo('a/one'), repo('a/two')];
  const own = await pickRepo({ tickets: tickets('a/two'), scm: scm({ repos }) }, ticket, repos);
  assert.ok(own.ok && own.repo.id === 'a/two');
  const only = await pickRepo({ tickets: tickets(), scm: scm({ repos: [repos[0]] }) }, ticket, [repos[0]]);
  assert.ok(only.ok && only.repo.id === 'a/one');
  const amb = await pickRepo({ tickets: tickets(), scm: scm({ repos }) }, ticket, repos);
  assert.ok(!amb.ok && amb.code === 'repo_ambiguous');
  assert.match(amb.ok ? '' : amb.reason, /T-1.*a\/one, a\/two/);
});

// --- The repository a ticket names settles it, when it names exactly one ---
const lib = [repo('acme/platform/web/shared-ui'), repo('acme/platform/web/storefront'), repo('acme/platform/api/billing')];
const named = (title: string, body = '') => ({ id: 't1', key: 'T-1', title, body }) as Ticket;
const pick = (t: Ticket, suggested: string | null = null, requested?: string) =>
  pickRepo({ tickets: tickets(suggested), scm: scm({ repos: lib }) }, t, lib, requested);

test('pickRepo: a ticket that names exactly one connected repository starts there', async () => {
  const body = await pick(named('Header overlaps', 'Seen in acme/platform/web/storefront on mobile.'));
  assert.ok(body.ok && body.repo.id === 'acme/platform/web/storefront');
  const title = await pick(named('Fix the header in shared-ui'));
  assert.ok(title.ok && title.repo.id === 'acme/platform/web/shared-ui');
});

test('pickRepo: one repository in the title settles it, even with others in the description', async () => {
  const got = await pick(named('Billing totals are off', 'The storefront and shared-ui show them too.'));
  assert.ok(got.ok && got.repo.id === 'acme/platform/api/billing');
});

test('pickRepo: several named and none settled is refused, naming the repositories the ticket mentions', async () => {
  const got = await pick(named('Header overlaps', 'Seen in storefront, and the fix is in shared-ui.'));
  assert.ok(!got.ok && got.code === 'repo_ambiguous');
  assert.match(got.ok ? '' : got.reason, /It mentions acme\/platform\/web\/storefront, acme\/platform\/web\/shared-ui/);
  const twoInTitle = await pick(named('Move the header from storefront into shared-ui'));
  assert.ok(!twoInTitle.ok && twoInTitle.code === 'repo_ambiguous');
  const none = await pick(named('Header overlaps'));
  assert.ok(!none.ok && !/It mentions/.test(none.reason), 'no mention: the reason only lists the choices');
});

test('pickRepo: the tracker\'s own repository and a requested one still win over a mention', async () => {
  const t = named('Fix the header in shared-ui');
  const own = await pick(t, 'acme/platform/api/billing');
  assert.ok(own.ok && own.repo.id === 'acme/platform/api/billing');
  const asked = await pick(t, 'acme/platform/api/billing', 'acme/platform/web/storefront');
  assert.ok(asked.ok && asked.repo.id === 'acme/platform/web/storefront');
});

test('previewRepo: says where a queued ticket starts and why, or null when a person must choose', () => {
  const p1 = previewRepo(tickets(), named('Fix the header in shared-ui'), lib);
  assert.equal(p1.repoId, 'acme/platform/web/shared-ui');
  assert.equal(p1.reason, 'The ticket title mentions shared-ui.');
  const own = previewRepo(tickets('acme/platform/api/billing'), named('Fix the header in shared-ui'), lib);
  assert.equal(own.repoId, 'acme/platform/api/billing');
  assert.deepEqual(own.mentionedRepoIds, ['acme/platform/web/shared-ui']);
  const amb = previewRepo(tickets(), named('Header', 'storefront and shared-ui'), lib);
  assert.equal(amb.repoId, null);
  assert.match(amb.reason, /It mentions/);
  assert.deepEqual(amb.mentionedRepoIds, ['acme/platform/web/storefront', 'acme/platform/web/shared-ui']);
  const only = previewRepo(tickets(), named('Header'), [lib[0]]);
  assert.equal(only.repoId, 'acme/platform/web/shared-ui');
});

test('previewRepo: a URL settles which host\'s acme/web a ticket means; the bare path does not', () => {
  const gh: Repo = { id: 'github:acme/web', path: 'acme/web', url: 'https://github.com/acme/web', defaultBranch: 'main', cloneUrl: 'https://github.com/acme/web.git', connection: 'github' };
  const gl: Repo = { id: 'gitlab:acme/web', path: 'acme/web', url: 'https://gitlab.com/acme/web', defaultBranch: 'main', cloneUrl: 'https://gitlab.com/acme/web.git', connection: 'gitlab' };
  const both = [gh, gl];
  assert.equal(previewRepo(tickets(), named('Header', 'See https://gitlab.com/acme/web/-/issues/3'), both).repoId, 'gitlab:acme/web');
  assert.equal(previewRepo(tickets(), named('Header', 'See https://github.com/acme/web/pull/3'), both).repoId, 'github:acme/web');
  const bare = previewRepo(tickets(), named('Fix the header in acme/web'), both);
  assert.equal(bare.repoId, null);
  assert.deepEqual(bare.mentionedRepoIds, []);
});

test('repoOnHost names the code host only when there are several', () => {
  const gl: Repo = { ...repo('acme/web'), id: 'gitlab:acme/web', connection: 'gitlab' };
  assert.equal(repoOnHost(gl, 1), 'acme/web');
  assert.equal(repoOnHost(gl, 2), 'acme/web on GitLab');
  assert.equal(repoOnHost({ id: 'github:acme/api', path: 'acme/api' }, 2), 'acme/api on GitHub', 'read from the id when the repo has no connection');
  assert.equal(repoOnHost(repo('acme/bare'), 2), 'acme/bare', 'a bare id with no connection names no host');
});

test('previewRepo with several code hosts says which host each reason means', () => {
  const gh: Repo = { ...repo('acme/web'), id: 'github:acme/web', connection: 'github' };
  const gl: Repo = { ...repo('acme/platform/shared-ui'), id: 'gitlab:acme/platform/shared-ui', connection: 'gitlab' };
  assert.equal(previewRepo(tickets(), named('Fix shared-ui'), [gh, gl], 'github', 2).reason, 'The ticket title mentions shared-ui on GitLab.');
  assert.equal(previewRepo(tickets('acme/web'), named('Header'), [gh, gl], 'github', 2).reason, 'This ticket belongs to acme/web on GitHub.');
  assert.equal(previewRepo(tickets(), named('Header'), [gl], 'gitlab', 2).reason, 'acme/platform/shared-ui on GitLab is the only repository connected.');
  assert.equal(previewRepo(tickets(), named('Header'), [gl], 'gitlab', 1).reason, 'acme/platform/shared-ui is the only repository connected.');
});

void MockTicketProvider;

/** github + gitlab, each with `paths`; `down` hosts fail their preflight. */
function twoHosts(paths: Record<'github' | 'gitlab', string[]>, down: string[] = []) {
  const host = (kind: 'github' | 'gitlab') => ({
    kind,
    preflight: async () => (down.includes(kind) ? { ok: false, reason: `${kind} token rejected` } : { ok: true, identity: kind }),
    searchRepos: async () => paths[kind].map(repo),
    getRepo: async () => { throw new Error('404'); },
  }) as unknown as ScmProvider;
  return new ScmSet(async (kind) => host(kind as 'github' | 'gitlab'), () => ['gitlab', 'github']).live;
}

test('several code hosts: one down still starts with the others\' repos; all down blocks with each reason', async () => {
  const one = await startReadiness(twoHosts({ gitlab: ['acme/platform/web'], github: ['acme/web'] }, ['github']));
  assert.ok(one.ok);
  assert.deepEqual(one.repos.map((r) => r.id), ['gitlab:acme/platform/web']);
  assert.deepEqual(one.hosts, [{ connection: 'gitlab', ok: true }, { connection: 'github', ok: false, reason: 'github token rejected' }]);
  const all = await startReadiness(twoHosts({ gitlab: ['acme/platform/web'], github: ['acme/web'] }, ['github', 'gitlab']));
  assert.ok(!all.ok && all.code === 'scm_not_connected');
  assert.match(all.reason, /gitlab: Gitlab token rejected\. github: Github token rejected\./);
  const empty = await startReadiness(twoHosts({ gitlab: [], github: ['acme/web'] }, ['github']));
  assert.ok(!empty.ok && empty.code === 'no_repos', 'the ready host has no repos');
});

test('pickRepo with several code hosts: the same path on two is ambiguous; a qualified ref or a unique path picks one', async () => {
  const scm = twoHosts({ gitlab: ['acme/web', 'acme/platform'], github: ['acme/web'] });
  const ready = await startReadiness(scm);
  assert.ok(ready.ok);
  const deps = { tickets: tickets(), scm };
  const amb = await pickRepo(deps, ticket, ready.repos, 'acme/web');
  assert.ok(!amb.ok && amb.code === 'repo_ambiguous');
  assert.match(amb.reason, /gitlab:acme\/web, github:acme\/web/);
  const q = await pickRepo(deps, ticket, ready.repos, 'github:acme/web');
  assert.ok(q.ok && q.repo.id === 'github:acme/web');
  const unique = await pickRepo(deps, ticket, ready.repos, 'acme/platform');
  assert.ok(unique.ok && unique.repo.id === 'gitlab:acme/platform');
  const suggested = await pickRepo({ tickets: tickets('acme/web'), scm }, ticket, ready.repos);
  assert.ok(!suggested.ok && suggested.code === 'repo_ambiguous', 'a ticket\'s own bare repo on two hosts is not guessed');
});

// --- #177: a configured repository that can't be used is left out, not fatal ---
const GONE = { repo: 'acme/gone', reason: 'The token can’t push to acme/gone.' };
function skipping(): ScmProvider {
  return {
    kind: 'github',
    preflight: async () => ({ ok: true, identity: 'me', skipped: [GONE] }),
    searchRepos: async () => [repo('acme/one'), repo('acme/two')],
    // getRepo would still read it: the token can see the repository, just not push.
    getRepo: async (id: string) => repo(id.replace(/^github:/, '')),
  } as unknown as ScmProvider;
}

test('#177: one skipped repository still starts with the others; skipped is qualified with its connection', async () => {
  const r = await startReadiness(skipping());
  assert.ok(r.ok);
  assert.deepEqual(r.repos.map((x) => x.id), ['acme/one', 'acme/two']);
  assert.deepEqual(r.skipped, [{ repo: 'github:acme/gone', reason: GONE.reason }]);
  const set = await startReadiness(new ScmSet(async () => skipping(), () => ['github']).live);
  assert.ok(set.ok);
  assert.deepEqual(set.skipped, [{ repo: 'github:acme/gone', reason: GONE.reason }]);
});

test('#177: pickRepo refuses a skipped repository, asked for or suggested, with its reason', async () => {
  const scm = skipping();
  const r = await startReadiness(scm);
  assert.ok(r.ok);
  for (const asked of ['acme/gone', 'github:acme/gone']) {
    const got = await pickRepo({ tickets: tickets(), scm }, ticket, r.repos, asked, r.skipped);
    assert.ok(!got.ok && got.code === 'repo_not_found', asked);
    assert.match(got.reason, /^The token can’t push to acme\/gone\. .*T-1 can’t start there\.$/);
  }
  const suggested = await pickRepo({ tickets: tickets('acme/gone'), scm }, ticket, r.repos, null, r.skipped);
  assert.ok(!suggested.ok && suggested.code === 'repo_not_found');
  const other = await pickRepo({ tickets: tickets(), scm }, ticket, r.repos, 'acme/two', r.skipped);
  assert.ok(other.ok && other.repo.id === 'acme/two', 'the others still pick');
});

// --- #177 review: a ticket about a skipped repository never lands in the only working one ---
const WEB = { repo: 'github:acme/web', reason: 'GitHub can’t find acme/web. It was renamed, deleted or made private, or the token can’t see it.' };
const PLATFORM = { repo: 'github:acme/platform', reason: 'GitHub can’t find acme/platform.', group: true as const };
const API = repo('acme/api');
const about = (title: string, body = '') => ({ id: 't1', key: 'T-1', title, body }) as Ticket;
const LEFT_OUT = /^GitHub can’t find acme\/web\. .*It was left out when source control was checked, so T-1 can’t start there\.$/;

/** pickRepo and previewRepo on one connected acme/api with acme/web (and a group) skipped. */
async function whereFor(t: Ticket, requested?: string) {
  const scm = { kind: 'github', getRepo: async (id: string) => repo(id.replace(/^github:/, '')) } as unknown as ScmProvider;
  const picked = await pickRepo({ tickets: tickets(), scm }, t, [API], requested, [WEB, PLATFORM]);
  const preview = previewRepo(tickets(), t, [API], 'github', 1, [WEB, PLATFORM]);
  return { picked, preview };
}

test('#177: a ticket that names only the skipped acme/web is refused, not sent to acme/api', async () => {
  const { picked, preview } = await whereFor(about('Fix the login page in acme/web'));
  assert.ok(!picked.ok && picked.code === 'repo_not_found');
  assert.match(picked.reason, LEFT_OUT);
  assert.equal(preview.repoId, null);
  assert.match(preview.reason, LEFT_OUT);
  assert.deepEqual(preview.mentionedRepoIds, [], 'mentionedRepoIds stays connected-only');
});

test('#177: title names the skipped repository, body the working one: refused', async () => {
  const { picked, preview } = await whereFor(about('Fix acme/web', 'The API in acme/api is fine.'));
  assert.ok(!picked.ok);
  assert.match(picked.reason, LEFT_OUT);
  assert.equal(preview.repoId, null);
  assert.deepEqual(preview.mentionedRepoIds, ['acme/api']);
});

test('#177: title names the working repository, body the skipped one: the working one', async () => {
  const { picked, preview } = await whereFor(about('Fix acme/api', 'Called from acme/web.'));
  assert.ok(picked.ok && picked.repo.id === 'acme/api');
  assert.equal(preview.repoId, 'acme/api');
  assert.equal(preview.reason, 'The ticket title mentions acme/api.');
});

test('#177: both named in the body settles nothing: ambiguous, never the only repository', async () => {
  const { picked, preview } = await whereFor(about('Fix the login', 'See acme/web and acme/api.'));
  assert.ok(!picked.ok && picked.code === 'repo_ambiguous');
  assert.match(picked.reason, /It mentions acme\/api/);
  assert.equal(preview.repoId, null);
});

test('#177: neither named: the only repository; a skipped group named in the text changes nothing', async () => {
  for (const t of [about('Fix the login'), about('Fix the login in acme/platform')]) {
    const { picked, preview } = await whereFor(t);
    assert.ok(picked.ok && picked.repo.id === 'acme/api', t.title);
    assert.equal(preview.repoId, 'acme/api', t.title);
    assert.equal(preview.reason, 'acme/api is the only repository connected.');
  }
});

test('#177: a requested working repository always starts there', async () => {
  const { picked } = await whereFor(about('Fix acme/web'), 'acme/api');
  assert.ok(picked.ok && picked.repo.id === 'acme/api');
});

test('#177: skippedAs finds a skipped repository by ref or bare path, never a skipped group', () => {
  const skipped = [WEB, PLATFORM];
  assert.equal(skippedAs(skipped, 'acme/web', 'github'), WEB);
  assert.equal(skippedAs(skipped, 'github:acme/web', 'github'), WEB);
  assert.equal(skippedAs(skipped, 'acme/platform', 'github'), undefined);
  assert.equal(skippedAs(skipped, 'acme/api', 'github'), undefined);
});
