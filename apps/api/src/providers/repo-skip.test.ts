import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Preflight } from '@asf/shared';
import { repoSkipReason } from './repo-skip.js';
import { GithubTicketProvider, parseTicketId } from './tickets/github.js';
import { GithubScmProvider } from './scm/github.js';
import { GitlabScmProvider } from './scm/gitlab.js';

/**
 * #177: one configured repository that can't be read is left out and the rest
 * still work, for every provider; a broken connection (dead token, rate limit,
 * server or network error) still fails.
 */

type Fail = { status: number; headers?: Record<string, string>; body?: string } | 'network';
type Outcome = 'ok' | 'nopush' | Fail;

const NOT_FOUND: Fail = { status: 404, body: '{"message":"Not Found"}' };
/** Failures that say nothing about one repository: the call must fail, never skip. */
const HARD: Record<string, Fail> = {
  '401': { status: 401, body: '{"message":"Bad credentials"}' },
  '403 with x-ratelimit-remaining: 0': { status: 403, headers: { 'x-ratelimit-remaining': '0' }, body: '{"message":"Forbidden"}' },
  '403 with retry-after': { status: 403, headers: { 'retry-after': '60' }, body: '{"message":"Forbidden"}' },
  '403 whose body says rate limit': { status: 403, body: '{"message":"You have exceeded a secondary rate limit."}' },
  '429': { status: 429, headers: { 'retry-after': '30' }, body: '{"message":"Too Many Requests"}' },
  '500': { status: 500, body: '{"message":"Server Error"}' },
  'a network error': 'network',
};

type Route = [RegExp, { json: unknown } | Fail];
function stub(routes: Route[]) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const hit = routes.find(([re]) => re.test(new URL(String(url)).pathname + new URL(String(url)).search));
    if (!hit) throw new Error(`no stub for ${url}`);
    const a = hit[1];
    if (a === 'network') throw new TypeError('fetch failed');
    if ('json' in a) return new Response(JSON.stringify(a.json), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(a.body ?? '', { status: a.status, headers: a.headers });
  }) as typeof fetch;
  return () => { globalThis.fetch = orig; };
}

const issue = (n: number) => ({ number: n, title: `t${n}`, body: '', html_url: `https://x/${n}`, state: 'open', labels: [], assignee: null, updated_at: '2026-12-01T00:00:00Z' });
const ghRepo = (rp: string, push = true) => ({ full_name: rp, html_url: `https://github.com/${rp}`, default_branch: 'main', clone_url: `https://github.com/${rp}.git`, id: 1, permissions: { push } });
const glProject = (p: string, level = 40) => ({
  id: 1, path_with_namespace: p, web_url: `https://gitlab.com/${p}`, default_branch: 'main',
  http_url_to_repo: `https://gitlab.com/${p}.git`, permissions: { project_access: { access_level: level }, group_access: null },
});
const enc = (p: string) => encodeURIComponent(p);

/** One provider under test: how to build it over `names`, its fetch routes, and the repo paths it lists. */
interface Subject {
  name: string;
  scm: boolean;
  names: string[];
  make(names: string[]): { preflight(): Promise<Preflight> };
  routes(world: Record<string, Outcome>): Route[];
  list(p: unknown): Promise<string[]>;
}

const SUBJECTS: Subject[] = [
  {
    name: 'GitHub tickets', scm: false, names: ['acme/a', 'acme/b', 'acme/c'],
    make: (repos) => new GithubTicketProvider({ token: 't', repos, bucketMap: [], apiUrl: 'https://api.github.com' }),
    routes: (world) => [[/^\/user$/, { json: { login: 'octocat' } }], ...Object.entries(world).flatMap(([rp, o]): Route[] =>
      typeof o === 'string' && o !== 'network'
        ? [[new RegExp(`^/repos/${rp}/issues\\?`), { json: [issue(1)] }], [new RegExp(`^/repos/${rp}$`), { json: ghRepo(rp, o === 'ok') }]]
        : [[new RegExp(`^/repos/${rp}(/|$)`), o]])],
    list: async (p) => [...new Set((await (p as GithubTicketProvider).list({ scope: [], limit: 100 })).tickets.map((t) => parseTicketId(t.id).repoPath))].sort(),
  },
  {
    name: 'GitHub code', scm: true, names: ['acme/a', 'acme/b', 'acme/c'],
    make: (repos) => new GithubScmProvider({ token: 't', repos, apiUrl: 'https://api.github.com', graphqlUrl: 'https://api.github.com/graphql', host: 'github.com' }),
    routes: (world) => [[/^\/user$/, { json: { login: 'octocat' } }], ...Object.entries(world).map(([rp, o]): Route =>
      [new RegExp(`^/repos/${rp}$`), typeof o === 'string' && o !== 'network' ? { json: ghRepo(rp, o === 'ok') } : o])],
    list: async (p) => (await (p as GithubScmProvider).searchRepos('')).map((r) => r.path).sort(),
  },
  {
    name: 'GitLab code (projects)', scm: true, names: ['acme/a', 'acme/b', 'acme/c'],
    make: (repos) => new GitlabScmProvider({ baseUrl: 'https://gitlab.com', token: 't', repos }),
    routes: (world) => [[/^\/api\/v4\/user$/, { json: { username: 'octocat' } }], ...Object.entries(world).map(([rp, o]): Route =>
      [new RegExp(`^/api/v4/projects/${enc(rp)}$`), typeof o === 'string' && o !== 'network' ? { json: glProject(rp, o === 'ok' ? 40 : 20) } : o])],
    list: async (p) => (await (p as GitlabScmProvider).searchRepos('')).map((r) => r.path).sort(),
  },
  {
    // Each group holds one project, named after it.
    name: 'GitLab code (groups)', scm: false, names: ['ga', 'gb', 'gc'],
    make: (groups) => new GitlabScmProvider({ baseUrl: 'https://gitlab.com', token: 't', repos: [], groups }),
    routes: (world) => [[/^\/api\/v4\/user$/, { json: { username: 'octocat' } }], ...Object.entries(world).flatMap(([g, o]): Route[] =>
      typeof o === 'string' && o !== 'network'
        ? [[new RegExp(`^/api/v4/groups/${g}$`), { json: { id: 1 } }], [new RegExp(`^/api/v4/groups/${g}/projects\\?`), { json: [glProject(`${g}/app`)] }]]
        : [[new RegExp(`^/api/v4/groups/${g}(/|$)`), o]])],
    list: async (p) => (await (p as GitlabScmProvider).searchRepos('')).map((r) => r.path).sort(),
  },
];

const listed = (s: Subject, names: string[]) => names.map((n) => (s.name.includes('groups') ? `${n}/app` : n)).sort();
const host = (s: Subject) => (s.name.startsWith('GitHub') ? 'GitHub' : 'GitLab');

for (const s of SUBJECTS) {
  const [a, b, c] = s.names;
  const world = (mid: Outcome): Record<string, Outcome> => ({ [a]: 'ok', [b]: mid, [c]: 'ok' });

  test(`${s.name}: the middle of three is 404, so the other two work and skipped names it`, async () => {
    const restore = stub(s.routes(world(NOT_FOUND)));
    try {
      const pf = await s.make(s.names).preflight();
      const group = s.name.includes('groups') ? { group: true } : {};
      assert.deepEqual(pf, { ok: true, identity: 'octocat', skipped: [{ repo: b, reason: `${host(s)} can’t find ${b}. It was renamed, deleted or made private, or the token can’t see it.`, ...group }] });
      assert.deepEqual(await s.list(s.make(s.names)), listed(s, [a, c]));
    } finally { restore(); }
  });

  test(`${s.name}: every one 404 fails the check, naming each`, async () => {
    const restore = stub(s.routes({ [a]: NOT_FOUND, [b]: NOT_FOUND, [c]: NOT_FOUND }));
    try {
      const pf = await s.make(s.names).preflight();
      assert.equal(pf.ok, false);
      for (const n of s.names) assert.match(pf.ok ? '' : pf.reason, new RegExp(`can’t find ${n}\\.`));
    } finally { restore(); }
  });

  for (const [what, fail] of Object.entries(HARD)) {
    test(`${s.name}: ${what} on one repository fails the check and the listing, never skips`, async () => {
      const restore = stub(s.routes(world(fail)));
      try {
        const pf = await s.make(s.names).preflight();
        assert.equal(pf.ok, false, 'preflight must fail');
        await assert.rejects(s.list(s.make(s.names)), 'the listing must fail');
      } finally { restore(); }
    });
  }

  test(`${s.name}: with nothing wrong the check reads exactly as before`, async () => {
    const restore = stub(s.routes({ [a]: 'ok', [b]: 'ok', [c]: 'ok' }));
    try {
      assert.deepEqual(await s.make(s.names).preflight(), { ok: true, identity: 'octocat' });
      assert.deepEqual(await s.list(s.make(s.names)), listed(s, s.names));
    } finally { restore(); }
  });

  if (s.scm) {
    test(`${s.name}: a repository without push access is skipped and left out of the picker`, async () => {
      const restore = stub(s.routes(world('nopush')));
      try {
        assert.deepEqual(await s.make(s.names).preflight(), { ok: true, identity: 'octocat', skipped: [{ repo: b, reason: `The token can’t push to ${b}.` }] });
        assert.deepEqual(await s.list(s.make(s.names)), [a, c]);
      } finally { restore(); }
    });
  }
}

test('GitLab: an explicit project and a group both skipped, alongside a working group: the rest still list', async () => {
  const restore = stub([
    [/^\/api\/v4\/user$/, { json: { username: 'octocat' } }],
    [/^\/api\/v4\/projects\/acme%2Fgone$/, NOT_FOUND],
    [/^\/api\/v4\/groups\/gone(\/|$)/, { status: 403, body: '{"message":"403 Forbidden"}' }],
    [/^\/api\/v4\/groups\/ga$/, { json: { id: 1 } }],
    [/^\/api\/v4\/groups\/ga\/projects\?/, { json: [glProject('ga/app')] }],
  ]);
  try {
    const p = () => new GitlabScmProvider({ baseUrl: 'https://gitlab.com', token: 't', repos: ['acme/gone'], groups: ['gone', 'ga'] });
    const pf = await p().preflight();
    assert.ok(pf.ok);
    assert.deepEqual(pf.skipped?.map((x) => x.repo), ['acme/gone', 'gone']);
    assert.deepEqual((await p().searchRepos('')).map((r) => r.path), ['ga/app']);
  } finally { restore(); }
});

test('GitHub tickets get(): a missing repository is a plain sentence naming it', async () => {
  const restore = stub([[/^\/repos\/acme\/gone(\/issues\/3)?$/, NOT_FOUND]]);
  try {
    const p = new GithubTicketProvider({ token: 't', repos: ['acme/gone'], bucketMap: [], apiUrl: 'https://api.github.com' });
    await assert.rejects(p.get('acme/gone#3'), { message: 'Can’t read acme/gone#3. GitHub can’t find acme/gone. It was renamed, deleted or made private, or the token can’t see it.' });
  } finally { restore(); }
  const again = stub([[/^\/repos\/acme\/gone\/issues\/3$/, { status: 500, body: 'boom' }]]);
  try {
    const p = new GithubTicketProvider({ token: 't', repos: ['acme/gone'], bucketMap: [], apiUrl: 'https://api.github.com' });
    await assert.rejects(p.get('acme/gone#3'), /→ 500: boom/);
  } finally { again(); }
});

test('repoSkipReason: 404, 410, 451 and a plain 403 skip; 401, 429, a rate-limited 403, 5xx and status 0 do not', () => {
  const err = (status: number, rest = '') => new Error(`GitHub GET /repos/acme/x → ${status}: ${rest}`);
  for (const st of [404, 410, 451, 403]) assert.equal(typeof repoSkipReason('GitHub', 'acme/x', err(st)), 'string', String(st));
  for (const e of [err(401), err(429), err(403, '(rate limited) {}'), err(403, 'API rate limit exceeded'), err(500), err(502), new TypeError('fetch failed')]) {
    assert.equal(repoSkipReason('GitHub', 'acme/x', e), null, e.message);
  }
});
