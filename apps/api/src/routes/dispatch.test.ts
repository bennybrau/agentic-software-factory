import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerDispatchRoutes } from './dispatch.js';
import { MockTicketProvider } from '../providers/tickets/mock.js';
import { MockScmProvider } from '../providers/scm/mock.js';
import type { TeamTemplate } from '@asf/shared';

// The dispatch route enforces the org cost caps (WP 7.4) before it asks the
// registry to create a run. It reaches the registry over HTTP via registry/client.ts,
// so we stub global fetch to fake the two RPCs it can call here — monthCost and
// createRun — and drive the caps from the environment (org cache is empty in a test).
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; for (const k of ['ORG_MAX_COST_USD', 'ORG_MONTHLY_BUDGET_USD', 'RUN_EVENT_SECRET', 'TICKET_ASSIGNEE', 'ROLE_SKILL_PLANNER', 'ROLE_SKILL_IMPLEMENTER']) delete process.env[k]; });

function stubRegistry(opts: { monthTotal?: number; onCreateRun?: (input: unknown) => void } = {}) {
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string; input?: unknown };
    if (body.op === 'monthCost') return json({ ok: true, result: { totalUsd: opts.monthTotal ?? 0 } });
    if (body.op === 'createRun') { opts.onCreateRun?.(body.input); return json({ ok: true, result: { run: { id: 'run_test' } } }); }
    return json({ ok: true, result: {} });
  }) as unknown as typeof fetch;
}
function json(obj: unknown) { return new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } }); }

async function app(tickets = new MockTicketProvider()) {
  const a = Fastify();
  registerDispatchRoutes(a, { tickets, scm: new MockScmProvider() });
  await a.ready();
  return a;
}

test('dispatch refuses a maxCostUsd above ORG_MAX_COST_USD, naming the limit', async () => {
  process.env.ORG_MAX_COST_USD = '10';
  stubRegistry();
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 50 } });
  assert.equal(res.statusCode, 400);
  const b = res.json();
  assert.equal(b.error, 'cost_cap');
  assert.match(b.reason, /ORG_MAX_COST_USD=10/);
  await a.close();
});

test('dispatch refuses a ticket that is already done', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  stubRegistry();
  const tickets = new MockTicketProvider();
  await tickets.transition('asf-1', 'done'); // asf-1 is now bucket=done, status=Done
  const a = await app(tickets);
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1' } });
  assert.equal(res.statusCode, 409);
  const b = res.json();
  assert.equal(b.error, 'ticket_done');
  assert.match(b.reason, /done/i);
  await a.close();
});

test('dispatch refuses once the month is over ORG_MONTHLY_BUDGET_USD', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '200';
  stubRegistry({ monthTotal: 250 });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, 'over_budget');
  await a.close();
});

test('the over_budget reason says what was spent against which budget, in plain words', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '250';
  stubRegistry({ monthTotal: 253.32 });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().reason,
    "This month's runs have cost $253.32, which has reached the monthly budget of $250. Raise the budget in Settings, or wait for next month.");
  await a.close();
});

test('dispatch under both caps creates the run (201)', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '200';
  stubRegistry({ monthTotal: 10 });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  assert.equal(res.json().run.id, 'run_test');
  await a.close();
});

test('the run records the per-role defaults; a modelOverride replaces one role only', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: { team: { roles: { role: string; model: string | null }[] } } | undefined;
  stubRegistry({ onCreateRun: (i) => { created = i as typeof created; } });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', modelOverrides: { tester: 'claude-opus-4-8' } } });
  assert.equal(res.statusCode, 201);
  assert.ok(created);
  const model = (role: string) => created!.team.roles.find((r) => r.role === role)!.model;
  assert.equal(model('planner'), 'claude-opus-4-8');
  assert.equal(model('tester'), 'claude-opus-4-8');
  assert.equal(model('reviewer'), 'claude-sonnet-5');
  await a.close();
});

test('a skillOverride lands on the created run team role; a blank clears it to null; others untouched', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: { team: { roles: { role: string; skill: string | null }[] } } | undefined;
  stubRegistry({ onCreateRun: (i) => { created = i as typeof created; } });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch',
    payload: { repoId: '1', skillOverrides: { implementer: '  prefer small diffs  ', reviewer: '' } } });
  assert.equal(res.statusCode, 201);
  assert.ok(created);
  const skill = (role: string) => created!.team.roles.find((r) => r.role === role)!.skill;
  assert.equal(skill('implementer'), 'prefer small diffs', 'the per-run skill is trimmed and stored');
  assert.equal(skill('reviewer'), null, 'a blank skill clears to null');
  assert.equal(skill('planner'), null, 'a role with no override is left at the team default (null)');
  await a.close();
});

test('the dispatch preview surfaces the org-tier role skills (orgRoleSkills)', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ROLE_SKILL_PLANNER = 'always list open questions';
  stubRegistry();
  const a = await app();
  const res = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
  assert.equal(res.statusCode, 200);
  const b = res.json();
  assert.equal(b.orgRoleSkills.planner, 'always list open questions');
  assert.ok(!('implementer' in b.orgRoleSkills), 'roles with no org skill are absent, not empty strings');
  await a.close();
});

test('an unknown model id is refused with 400 bad_model, before any run is created', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  let createRunCalls = 0;
  stubRegistry({ onCreateRun: () => { createRunCalls++; } });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', modelOverrides: { planner: 'gpt-9' } } });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, 'bad_model');
  assert.match(res.json().reason, /planner/);
  assert.match(res.json().reason, /gpt-9/);
  assert.equal(createRunCalls, 0);
  await a.close();
});

test('the dispatch preview carries the model catalogue and the resolved defaults', async () => {
  stubRegistry();
  const a = await app();
  const res = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
  assert.equal(res.statusCode, 200);
  const b = res.json();
  assert.ok(Array.isArray(b.models) && b.models.some((m: { id: string }) => m.id === 'claude-opus-4-8'));
  assert.equal(b.defaultModels.planner, 'claude-opus-4-8');
  assert.equal(b.defaultModels.reviewer, 'claude-sonnet-5');
  // effort catalogue + resolved defaults ride along (M11 effort work)
  assert.ok(Array.isArray(b.efforts) && b.efforts.includes('high'));
  assert.equal(b.defaultEfforts.planner, 'high');
  assert.equal(b.defaultEfforts.reviewer, 'medium');
  await a.close();
});

test('a successful dispatch moves the ticket into its in-progress status', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  stubRegistry({ monthTotal: 0 });
  const tickets = new MockTicketProvider();
  const before = await tickets.get('asf-1');
  assert.equal(before.status, 'To Do');
  const a = await app(tickets);
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  // The default TICKET_STATUS_INPROGRESS matches the mock's Start→In Progress transition.
  const after = await tickets.get('asf-1');
  assert.equal(after.status, 'In Progress');
  assert.equal(after.bucket, 'inflight');
  await a.close();
});

test('a successful dispatch assigns the ticket to TICKET_ASSIGNEE when set', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  process.env.TICKET_ASSIGNEE = 'asf-factory-bot';
  stubRegistry({ monthTotal: 0 });
  const tickets = new MockTicketProvider();
  assert.equal((await tickets.get('asf-1')).assignee, null);
  const a = await app(tickets);
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  assert.equal((await tickets.get('asf-1')).assignee, 'asf-factory-bot');
  await a.close();
});

test('a successful dispatch leaves the assignee alone when TICKET_ASSIGNEE is blank', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  // TICKET_ASSIGNEE unset → default '' → assignment disabled.
  stubRegistry({ monthTotal: 0 });
  const tickets = new MockTicketProvider();
  const a = await app(tickets);
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  assert.equal((await tickets.get('asf-1')).assignee, null);
  await a.close();
});

test('a zero ORG_MONTHLY_BUDGET_USD means no budget check (does not call monthCost)', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let monthCostCalled = false;
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string };
    if (body.op === 'monthCost') { monthCostCalled = true; return json({ ok: true, result: { totalUsd: 9999 } }); }
    return json({ ok: true, result: { run: { id: 'run_test' } } });
  }) as unknown as typeof fetch;
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  assert.equal(monthCostCalled, false);
  await a.close();
});

// --- WP 4.3: repo-binding suggestion in the preview ---
import { GithubTicketProvider } from '../providers/tickets/github.js';
import { GithubScmProvider } from '../providers/scm/github.js';

function stubGithub(routes: Array<{ m: string; re: RegExp; json: unknown }>) {
  const orig = global.fetch;
  global.fetch = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const r = routes.find((x) => x.m === method && x.re.test(String(url)));
    if (!r) return json({ ok: true, result: {} }); // registry RPCs fall through harmlessly
    return new Response(JSON.stringify(r.json), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return () => { global.fetch = orig; };
}

test('preview suggests the issue\'s own repo when the SCM knows it', async () => {
  const restore = stubGithub([
    { m: 'GET', re: /\/repos\/acme\/scratch\/issues\/9$/, json: { number: 9, title: 'T', body: '', html_url: 'https://github.com/acme/scratch/issues/9', state: 'open', labels: [], assignee: null, updated_at: '2026-09-14T00:00:00Z' } },
    { m: 'GET', re: /\/repos\/acme\/scratch$/, json: { full_name: 'acme/scratch', html_url: 'https://github.com/acme/scratch', default_branch: 'main', clone_url: 'https://github.com/acme/scratch.git', id: 1, permissions: { push: true } } },
  ]);
  try {
    const a = Fastify();
    const tickets = new GithubTicketProvider({ token: 't', repos: ['acme/scratch'], bucketMap: [], apiUrl: 'https://api.github.com' });
    const scm = new GithubScmProvider({ token: 't', repos: ['acme/scratch'], apiUrl: 'https://api.github.com', graphqlUrl: 'https://api.github.com/graphql', host: 'github.com' });
    registerDispatchRoutes(a, { tickets, scm });
    await a.ready();
    const res = await a.inject({ method: 'GET', url: '/api/tickets/acme%2Fscratch%239/dispatch' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().suggestedRepoId, 'acme/scratch');
    await a.close();
  } finally { restore(); }
});

// #177: acme/web is readable but read-only, so the start check leaves it out. getRepo would still
// read it, so neither the POST nor the preview may fall back to it.
const ghRepoJson = (rp: string, push: boolean) => ({ full_name: rp, html_url: `https://github.com/${rp}`, default_branch: 'main', clone_url: `https://github.com/${rp}.git`, id: rp.length, permissions: { push } });
const readOnlyWeb = [
  { m: 'GET', re: /\/user$/, json: { login: 'octocat' } },
  { m: 'GET', re: /\/repos\/acme\/api$/, json: ghRepoJson('acme/api', true) },
  { m: 'GET', re: /\/repos\/acme\/web$/, json: ghRepoJson('acme/web', false) },
  { m: 'GET', re: /\/repos\/acme\/web\/issues\/9$/, json: { number: 9, title: 'T', body: '', html_url: 'https://github.com/acme/web/issues/9', state: 'open', labels: [], assignee: null, updated_at: '2026-09-14T00:00:00Z' } },
];
async function readOnlyWebApp(tickets: GithubTicketProvider | MockTicketProvider) {
  const a = Fastify();
  const scm = new GithubScmProvider({ token: 't', repos: ['acme/api', 'acme/web'], apiUrl: 'https://api.github.com', graphqlUrl: 'https://api.github.com/graphql', host: 'github.com' });
  registerDispatchRoutes(a, { tickets, scm });
  await a.ready();
  return a;
}

test('#177: dispatch into a read-only repository getRepo can still read is refused with its reason', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  const restore = stubGithub(readOnlyWeb);
  try {
    const a = await readOnlyWebApp(new MockTicketProvider());
    const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: 'acme/web', maxCostUsd: 15 } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'repo_not_found');
    assert.match(res.json().reason, /^The token can’t push to acme\/web\. It was left out when source control was checked, so ASF-1 can’t start there\.$/);
    await a.close();
  } finally { restore(); }
});

test('#177: the preview suggests nothing for an issue whose own repository was left out', async () => {
  const restore = stubGithub(readOnlyWeb);
  try {
    const a = await readOnlyWebApp(new GithubTicketProvider({ token: 't', repos: ['acme/api', 'acme/web'], bucketMap: [], apiUrl: 'https://api.github.com' }));
    const res = await a.inject({ method: 'GET', url: '/api/tickets/acme%2Fweb%239/dispatch' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().suggestedRepoId, null);
    assert.deepEqual(res.json().repos.map((r: { path: string }) => r.path), ['acme/api']);
    // Queued, it would not start in the only working repository either.
    const queued = await a.inject({ method: 'POST', url: '/api/tickets/repo-preview', payload: { ids: ['acme/web#9'] } });
    const [p] = queued.json().previews as { repoId: string | null; reason: string }[];
    assert.equal(p.repoId, null);
    assert.match(p.reason, /^The token can’t push to acme\/web\. It was left out/);
    await a.close();
  } finally { restore(); }
});

test('#177: the preview preselects nothing when the title names a left-out repository, even if the body names a working one', async () => {
  const restore = stubGithub(readOnlyWeb);
  try {
    const tickets = new MockTicketProvider();
    const get = tickets.get.bind(tickets);
    let text = { title: 'Fix acme/web', body: 'The API in acme/api is fine.' };
    tickets.get = async (id: string) => ({ ...(await get(id)), ...text });
    const a = await readOnlyWebApp(tickets);
    const suggested = async () => (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json().suggestedRepoId;
    assert.equal(await suggested(), null);
    text = { title: 'Fix acme/api', body: 'Called from acme/web.' };
    assert.equal(await suggested(), 'acme/api', 'the working one is still preselected when the title names it');
    await a.close();
  } finally { restore(); }
});

test('preview suggestedRepoId is null for a mock ticket (provider has no suggestion)', async () => {
  const a = await app();
  const res = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().suggestedRepoId, null);
  await a.close();
});

test('preview suggests the repository of the run that added an agent to-do', async () => {
  const task = { id: 'adhoc:0123456789abcdef', key: 'ADHOC-01234567', title: 'Follow-up', body: '', createdBy: 'agent:implementer',
    attachments: [], createdAt: '2026-11-01T00:00:00.000Z', sourceRepoId: 'example/app' };
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string };
    return json({ ok: true, result: body.op === 'getAdhoc' ? { task } : {} });
  }) as unknown as typeof fetch;
  const a = await app();
  const res = await a.inject({ method: 'GET', url: `/api/tickets/${encodeURIComponent(task.id)}/dispatch` });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().suggestedRepoId, '1');
  await a.close();
});

// --- A repository the ticket names is preselected, with the reason ---
import type { Repo } from '@asf/shared';

/** Mock source control with several GitLab-style repositories (id === path). */
class ManyReposScm extends MockScmProvider {
  constructor(private list: Repo[]) { super(); }
  override async searchRepos() { return this.list; }
  override async getRepo(idOrPath: string) { const r = this.list.find((x) => x.id === idOrPath || x.path === idOrPath); if (!r) throw new Error('no repo'); return r; }
}
const glRepo = (path: string): Repo => ({ id: path, path, url: `https://gitlab.com/${path}`, defaultBranch: 'main', cloneUrl: `https://gitlab.com/${path}.git` });
const manyRepos = [glRepo('acme/platform/web/shared-components-web'), glRepo('acme/platform/web/shared-ui'), glRepo('acme/platform/api/billing')];

async function previewFor(tickets: MockTicketProvider, id: string, repos = manyRepos) {
  const a = Fastify();
  registerDispatchRoutes(a, { tickets, scm: new ManyReposScm(repos) });
  await a.ready();
  const res = await a.inject({ method: 'GET', url: `/api/tickets/${encodeURIComponent(id)}/dispatch` });
  await a.close();
  assert.equal(res.statusCode, 200);
  return res.json() as { suggestedRepoId: string | null; suggestedRepoReason: string | null; mentionedRepoIds: string[] };
}

test('preview preselects the repository the ticket title names, and says why', async () => {
  const tickets = new MockTicketProvider();
  await tickets.update('asf-1', { title: 'Header overlaps in shared-ui', body: 'Also check acme/platform/web/shared-components-web.' });
  const p = await previewFor(tickets, 'asf-1');
  assert.equal(p.suggestedRepoId, 'acme/platform/web/shared-ui');
  assert.equal(p.suggestedRepoReason, 'The ticket title mentions shared-ui.');
  assert.deepEqual(p.mentionedRepoIds, ['acme/platform/web/shared-ui', 'acme/platform/web/shared-components-web']);
});

test('preview falls back to a repository the description names', async () => {
  const tickets = new MockTicketProvider();
  await tickets.update('asf-1', { body: 'See https://gitlab.com/acme/platform/api/billing/-/merge_requests/4' });
  const p = await previewFor(tickets, 'asf-1');
  assert.equal(p.suggestedRepoId, 'acme/platform/api/billing');
  assert.equal(p.suggestedRepoReason, 'The ticket description mentions acme/platform/api/billing.');
});

test('preview with no repository named suggests none (the page falls back to the first)', async () => {
  const p = await previewFor(new MockTicketProvider(), 'asf-1');
  assert.equal(p.suggestedRepoId, null);
  assert.equal(p.suggestedRepoReason, null);
  assert.deepEqual(p.mentionedRepoIds, []);
});

function stubAdhoc(task: Record<string, unknown>) {
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string };
    return json({ ok: true, result: body.op === 'getAdhoc' ? { task } : {} });
  }) as unknown as typeof fetch;
}
const adhocTask = { id: 'adhoc:0123456789abcdef', key: 'ADHOC-01234567', title: 'Make the buttons rounder', createdBy: 'ann', attachments: [], createdAt: '2026-11-01T00:00:00.000Z' };

test('a chat task\'s appended list of connected repositories is not a mention', async () => {
  const list = '\n\nRepositories connected:\n' + manyRepos.map((r) => `- ${r.path}`).join('\n');
  stubAdhoc({ ...adhocTask, body: `Do it in shared-components-web please.${list}` });
  const named = await previewFor(new MockTicketProvider(), adhocTask.id);
  assert.equal(named.suggestedRepoId, 'acme/platform/web/shared-components-web');
  assert.deepEqual(named.mentionedRepoIds, ['acme/platform/web/shared-components-web']);
  stubAdhoc({ ...adhocTask, body: `Round them everywhere.${list}` });
  const none = await previewFor(new MockTicketProvider(), adhocTask.id);
  assert.equal(none.suggestedRepoId, null);
  assert.deepEqual(none.mentionedRepoIds, []);
});

test('POST /api/tickets/repo-preview says where each ticket would start if queued', async () => {
  const tickets = new MockTicketProvider();
  await tickets.update('asf-1', { title: 'Header overlaps in shared-ui' });
  await tickets.update('asf-2', { title: 'Totals', body: 'billing and shared-ui both show it' });
  const a = Fastify();
  registerDispatchRoutes(a, { tickets, scm: new ManyReposScm(manyRepos) });
  await a.ready();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/repo-preview', payload: { ids: ['asf-1', 'asf-2', 'nope'] } });
  assert.equal(res.statusCode, 200);
  const b = res.json() as { repos: { id: string }[]; previews: { ticketId: string; repoId: string | null; reason: string }[] };
  assert.equal(b.repos.length, 3);
  assert.deepEqual(b.previews.map((p) => p.repoId), ['acme/platform/web/shared-ui', null, null]);
  assert.match(b.previews[1].reason, /It mentions acme\/platform\/api\/billing, acme\/platform\/web\/shared-ui/);
  assert.match(b.previews[2].reason, /Couldn't read ticket nope/);
  const bad = await a.inject({ method: 'POST', url: '/api/tickets/repo-preview', payload: { ids: [] } });
  assert.equal(bad.statusCode, 400);
  await a.close();
});

test('the tracker\'s own repository wins over a mention, with its reason', async () => {
  stubAdhoc({ ...adhocTask, body: 'Follow up in shared-ui', sourceRepoId: 'acme/platform/api/billing' });
  const p = await previewFor(new MockTicketProvider(), adhocTask.id);
  assert.equal(p.suggestedRepoId, 'acme/platform/api/billing');
  assert.equal(p.suggestedRepoReason, 'The run that added this to-do worked in acme/platform/api/billing.');
  assert.deepEqual(p.mentionedRepoIds, ['acme/platform/web/shared-ui']);
});

test('with several code hosts the preview reason names the repository\'s host; with one it does not', async () => {
  const hostScm = (kind: 'github' | 'gitlab', paths: string[]) => Object.assign(new ManyReposScm(paths.map(glRepo)), { kind });
  const twoHosts = new ScmSet(async (k) => hostScm(k as 'github' | 'gitlab', k === 'gitlab' ? ['acme/platform/web/shared-ui'] : ['acme/web']), () => ['gitlab', 'github']).live;
  const tickets = new MockTicketProvider();
  await tickets.update('asf-1', { title: 'Header overlaps in shared-ui', body: '' });
  const a = Fastify();
  registerDispatchRoutes(a, { tickets, scm: twoHosts });
  await a.ready();
  const res = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
  assert.equal(res.json().suggestedRepoId, 'gitlab:acme/platform/web/shared-ui');
  assert.equal(res.json().suggestedRepoReason, 'The ticket title mentions shared-ui on GitLab.');
  const q = await a.inject({ method: 'POST', url: '/api/tickets/repo-preview', payload: { ids: ['asf-1'] } });
  assert.equal(q.json().previews[0].reason, 'The ticket title mentions shared-ui on GitLab.');
  await a.close();
  const one = await previewFor(tickets, 'asf-1');
  assert.equal(one.suggestedRepoReason, 'The ticket title mentions shared-ui.');
});

// --- M8 WP D: model catalogue as data, filtered by what the live fleet runs ---
import { registerAdminRoutes } from './admin.js';
import { TicketSet } from '../providers/tickets/set.js';
import { ScmSet } from '../providers/scm/set.js';
import { loadOrgSettings } from '../settings.js';

const deepseek = { id: 'deepseek-chat', providerId: 'deepseek', tier: 'balanced', runtimes: ['codex'], rate: { inputPerM: 0.27, outputPerM: 1.1 } };

/** A registry stub with an in-memory org_setting table and a fleet advertising `runtimes` (one worker each). */
function stubFleet(fleet: string[][], opts: { onCreateRun?: (input: unknown) => void } = {}) {
  const org: Record<string, unknown> = {};
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string; key?: string; value?: unknown; input?: unknown };
    if (body.op === 'listFleet') return json({ ok: true, result: { workers: fleet.map((runtimes, i) => ({ id: `w${i}`, host: 'h', runtimes, authMode: null, maxConcurrent: 1, running: 0, lastHeartbeat: new Date().toISOString() })), capacity: fleet.length, running: 0 } });
    if (body.op === 'getOrgSettings') return json({ ok: true, result: { settings: org } });
    if (body.op === 'putOrgSetting') { org[body.key!] = body.value; return json({ ok: true, result: { ok: true } }); }
    if (body.op === 'monthCost') return json({ ok: true, result: { totalUsd: 0 } });
    if (body.op === 'createRun') { opts.onCreateRun?.(body.input); return json({ ok: true, result: { run: { id: 'run_test' } } }); }
    return json({ ok: true, result: {} });
  }) as unknown as typeof fetch;
  return org;
}

/** Clear the api's org cache so a catalogue set in one test does not leak into the next. */
async function clearOrg() { stubFleet([]); await loadOrgSettings(); }

test('the preview lists the fleet runtimes and only the models the fleet can run', async () => {
  const org = stubFleet([['claude-code']]);
  org.MODEL_CATALOG_EXTRA = { models: [deepseek] };
  await loadOrgSettings();
  try {
    const a = await app();
    const b = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
    assert.deepEqual(b.runtimes, ['claude-code']);
    assert.ok(b.models.some((m: { id: string }) => m.id === 'claude-opus-4-8'));
    assert.ok(!b.models.some((m: { id: string }) => m.id === 'deepseek-chat'), 'no live worker runs codex');
    assert.deepEqual(b.models.find((m: { id: string }) => m.id === 'claude-opus-4-8').runtimes, ['claude-code', 'opencode']);
    assert.equal(b.defaultRuntimes.planner, 'claude-code');
    await a.close();
  } finally { await clearOrg(); }
});

test('with no live worker the preview shows every model and the dispatch is not refused', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  const org = stubFleet([]);
  org.MODEL_CATALOG_EXTRA = { models: [deepseek] };
  await loadOrgSettings();
  try {
    const a = await app();
    const b = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
    assert.deepEqual(b.runtimes, []);
    assert.ok(b.models.some((m: { id: string }) => m.id === 'deepseek-chat'));
    const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', runtimeOverrides: { tester: 'codex' }, modelOverrides: { tester: 'deepseek-chat' } } });
    assert.equal(res.statusCode, 201);
    await a.close();
  } finally { await clearOrg(); }
});

test('a role whose runtime no live worker offers is refused with 400 no_worker_for_runtime', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  let createRunCalls = 0;
  const org = stubFleet([['claude-code']], { onCreateRun: () => { createRunCalls++; } });
  org.MODEL_CATALOG_EXTRA = { models: [deepseek] };
  await loadOrgSettings();
  try {
    const a = await app();
    const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', runtimeOverrides: { tester: 'codex' }, modelOverrides: { tester: 'deepseek-chat' } } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'no_worker_for_runtime');
    assert.match(res.json().reason, /codex/);
    assert.match(res.json().reason, /tester/);
    assert.equal(createRunCalls, 0);
    await a.close();
  } finally { await clearOrg(); }
});

test('a runtime the model does not list is refused as bad_model; a good pair on a live runtime is stored', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  let created: { team: { roles: { role: string; model: string | null; runtime: string }[] } } | undefined;
  const org = stubFleet([['claude-code'], ['codex']], { onCreateRun: (i) => { created = i as typeof created; } });
  org.MODEL_CATALOG_EXTRA = { models: [deepseek] };
  await loadOrgSettings();
  try {
    const a = await app();
    const bad = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', runtimeOverrides: { tester: 'codex' } } });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.json().error, 'bad_model', 'claude-sonnet-5 does not run on codex');
    const ok = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', runtimeOverrides: { tester: 'codex' }, modelOverrides: { tester: 'deepseek-chat' } } });
    assert.equal(ok.statusCode, 201);
    const tester = created!.team.roles.find((r) => r.role === 'tester')!;
    assert.equal(tester.model, 'deepseek-chat');
    assert.equal(tester.runtime, 'codex');
    assert.equal(created!.team.roles.find((r) => r.role === 'planner')!.runtime, 'claude-code');
    await a.close();
  } finally { await clearOrg(); }
});

test('done when: PUT MODEL_CATALOG_EXTRA and the model appears in the preview with no restart; a bad shape is a 400', async () => {
  stubFleet([['claude-code', 'codex']]);
  await loadOrgSettings();
  try {
    const a = Fastify();
    const tickets = new MockTicketProvider();
    registerDispatchRoutes(a, { tickets, scm: new MockScmProvider() });
    registerAdminRoutes(a, { ticketSet: new TicketSet(async () => tickets, () => ['mock']), scmSet: new ScmSet(async () => new MockScmProvider(), () => ['mock']) });
    await a.ready();
    const before = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
    assert.ok(!before.models.some((m: { id: string }) => m.id === 'deepseek-chat'));

    const badPut = await a.inject({ method: 'PUT', url: '/api/settings/MODEL_CATALOG_EXTRA', payload: { value: { models: [{ id: 'x', tier: 'huge' }] } } });
    assert.equal(badPut.statusCode, 400);
    assert.equal(badPut.json().error, 'setting_error');
    assert.match(badPut.json().reason, /MODEL_CATALOG_EXTRA/);

    const put = await a.inject({ method: 'PUT', url: '/api/settings/MODEL_CATALOG_EXTRA', payload: { value: { models: [deepseek] } } });
    assert.equal(put.statusCode, 200);
    const after = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
    const m = after.models.find((x: { id: string }) => x.id === 'deepseek-chat');
    assert.ok(m, 'the extra model is in the preview');
    assert.deepEqual(m.runtimes, ['codex']);
    assert.deepEqual([...after.runtimes].sort(), ['claude-code', 'codex']);
    await a.close();
  } finally { await clearOrg(); }
});

test('dispatch refuses (409) with no repository to put code in, and never creates a run', async () => {
  let created = false;
  stubRegistry({ onCreateRun: () => { created = true; } });
  const a = Fastify();
  registerDispatchRoutes(a, { tickets: new MockTicketProvider(), scm: new MockScmProvider('') });
  await a.ready();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { maxCostUsd: 15 } });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'scm_not_connected');
  assert.equal(res.json().link, '/settings#code');
  assert.equal(created, false);
  // The preview says the same thing up front, so the Start button can stay off.
  const pv = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
  assert.equal(pv.blocker.code, 'scm_not_connected');
  assert.match(pv.whyNot[0], /Connect the repository/);
  const ready = (await a.inject({ method: 'GET', url: '/api/start-readiness' })).json();
  assert.equal(ready.ok, false);
  await a.close();
});

test('dispatch with no repoId binds the only repository, so every run has somewhere to put code', async () => {
  let input: { repoId?: string | null } | undefined;
  stubRegistry({ onCreateRun: (i) => { input = i as typeof input; } });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { maxCostUsd: 15 } });
  assert.equal(res.statusCode, 201);
  assert.equal(input?.repoId, '1');
  await a.close();
});

test('skipRoles switches roles off for this run only; skipping the implementer is a 400 pipeline_config', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: { team: { roles: { role: string }[] } } | undefined;
  stubRegistry({ onCreateRun: (i) => { created = i as typeof created; } });
  const a = await app();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', skipRoles: ['planner', 'tester'] } });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(created!.team.roles.map((r) => r.role), ['implementer', 'reviewer']);

  created = undefined;
  const bad = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', skipRoles: ['implementer'] } });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().error, 'pipeline_config');
  assert.equal(created, undefined, 'no run is created');
  await a.close();
});

test('the dispatch preview lists the roles the org switched off (none by default)', async () => {
  stubRegistry();
  const a = await app();
  const res = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
  assert.deepEqual(res.json().orgDisabledRoles, []);
  await a.close();
});

test('done when (#1): a Vertex org adds its ids + MODEL_ALLOWLIST; the preview offers only those and a fresh install still dispatches', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  let created: { team: { roles: { role: string; model: string | null }[] } } | undefined;
  stubFleet([['claude-code']], { onCreateRun: (input) => { created = input as typeof created; } });
  await loadOrgSettings();
  try {
    const a = Fastify();
    const tickets = new MockTicketProvider();
    registerDispatchRoutes(a, { tickets, scm: new MockScmProvider() });
    registerAdminRoutes(a, { ticketSet: new TicketSet(async () => tickets, () => ['mock']), scmSet: new ScmSet(async () => new MockScmProvider(), () => ['mock']) });
    await a.ready();
    const vertexHaiku = { id: 'claude-haiku-4-5@20251001', tier: 'fast', providerId: 'anthropic', runtimes: ['claude-code'] };
    assert.equal((await a.inject({ method: 'PUT', url: '/api/settings/MODEL_CATALOG_EXTRA', payload: { value: { models: [vertexHaiku] } } })).statusCode, 200);
    assert.equal((await a.inject({ method: 'PUT', url: '/api/settings/MODEL_ALLOWLIST', payload: { value: 'claude-haiku-4-5@20251001, claude-sonnet-5' } })).statusCode, 200);
    const pv = (await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' })).json();
    assert.deepEqual(pv.models.map((m: { id: string }) => m.id).sort(), ['claude-haiku-4-5@20251001', 'claude-sonnet-5']);
    assert.ok(!pv.models.some((m: { id: string }) => m.id === 'claude-fable-5-1'), 'fable gone');
    assert.equal(pv.defaultModels.planner, 'claude-sonnet-5', 'hidden opus-4-8 template default -> allowed substitute');
    assert.deepEqual(pv.whyNot, []);
    const ok = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { repoId: '1', modelOverrides: { tester: 'claude-haiku-4-5@20251001' } } });
    assert.equal(ok.statusCode, 201, ok.body);
    assert.ok(created);
    const roles = Object.fromEntries(created.team.roles.map((r) => [r.role, r.model]));
    assert.deepEqual(roles, { planner: 'claude-sonnet-5', implementer: 'claude-sonnet-5', tester: 'claude-haiku-4-5@20251001', reviewer: 'claude-sonnet-5' });
    // an allowlist nothing can run: the preview explains instead of a 500
    assert.equal((await a.inject({ method: 'PUT', url: '/api/settings/MODEL_ALLOWLIST', payload: { value: 'typo' } })).statusCode, 200);
    const bad = await a.inject({ method: 'GET', url: '/api/tickets/asf-1/dispatch' });
    assert.equal(bad.statusCode, 200);
    assert.ok(bad.json().whyNot.some((w: string) => /no allowed model can run/.test(w)));
    await a.close();
  } finally { await clearOrg(); }
});

test('reviewOf: a review-only run of the PR, in the PR\'s repository, reviewer only, no loop', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: { repoId: string; team: TeamTemplate } | undefined;
  stubRegistry({ onCreateRun: (i) => { created = i as typeof created; } });
  const scm = new MockScmProvider();
  const repo = await scm.getRepo('example/app');
  await scm.openChangeRequest(repo, { head: 'feature/x', base: 'develop', title: 't', body: '', draft: false });
  const a = Fastify();
  registerDispatchRoutes(a, { tickets: new MockTicketProvider(), scm });
  await a.ready();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { reviewOf: 'please review https://github.com/example/app/pull/1' } });
  assert.equal(res.statusCode, 201);
  assert.equal(created!.repoId, '1');
  assert.deepEqual(created!.team.roles.map((r) => r.role), ['reviewer']);
  assert.equal(created!.team.loop, null);
  assert.equal(created!.team.mergeEnabled, false);
  assert.deepEqual(created!.team.reviewTarget, {
    url: 'https://github.com/example/app/pull/1', number: 1, headBranch: 'feature/x', baseBranch: 'develop', fetchRef: 'refs/pull/1/head',
  });
  await a.close();
});

test('reviewOf: a GitLab URL fetches the merge-request ref', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: { team: TeamTemplate } | undefined;
  stubRegistry({ onCreateRun: (i) => { created = i as typeof created; } });
  const scm = new MockScmProvider();
  await scm.openChangeRequest(await scm.getRepo('example/app'), { head: 'f', base: 'main', title: 't', body: '', draft: false });
  const a = Fastify();
  registerDispatchRoutes(a, { tickets: new MockTicketProvider(), scm });
  await a.ready();
  const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { reviewOf: 'Review https://gitlab.com/example/app/-/merge_requests/1' } });
  assert.equal(res.statusCode, 201);
  assert.equal(created!.team.reviewTarget?.fetchRef, 'refs/merge-requests/1/head');
  await a.close();
});

test('reviewOf: an unparsable URL or an unreachable PR is a 400 bad_review_target and no run', async () => {
  process.env.ORG_MAX_COST_USD = '100';
  process.env.ORG_MONTHLY_BUDGET_USD = '0';
  let created: unknown;
  stubRegistry({ onCreateRun: (i) => { created = i; } });
  const a = await app();
  for (const reviewOf of ['review the login page', 'review https://github.com/example/app/pull/99', 'review https://github.com/nobody/else/pull/1']) {
    const res = await a.inject({ method: 'POST', url: '/api/tickets/asf-1/dispatch', payload: { reviewOf } });
    assert.equal(res.statusCode, 400, reviewOf);
    assert.equal(res.json().error, 'bad_review_target', reviewOf);
  }
  assert.equal(created, undefined, 'no run is created');
  await a.close();
});

// --- M12: qualified ids at the api seam (qualifyTickets / qualifyScm wrap the live providers) ---
import { qualifyTickets } from '../providers/tickets/set.js';
import { qualifyScm } from '../providers/scm/set.js';

test('through the wrappers: the registry gets a native ticketId, its connection, and a qualified repoId; bare ids still work', async () => {
  for (const [ticketId, repoId] of [['mock:asf-1', 'mock:1'], ['asf-1', '1'], ['asf-1', undefined]]) {
    let input: { ticketId?: string; ticketProvider?: string; repoId?: string | null } | undefined;
    stubRegistry({ onCreateRun: (i) => { input = i as typeof input; } });
    const a = Fastify();
    registerDispatchRoutes(a, { tickets: qualifyTickets(new MockTicketProvider()), scm: qualifyScm(new MockScmProvider()) });
    await a.ready();
    const res = await a.inject({ method: 'POST', url: `/api/tickets/${encodeURIComponent(ticketId!)}/dispatch`, payload: { maxCostUsd: 15, repoId } });
    await a.close();
    assert.equal(res.statusCode, 201, res.body);
    assert.deepEqual([input?.ticketId, input?.ticketProvider, input?.repoId], ['asf-1', 'mock', 'mock:1']);
  }
});

test('through the wrappers: an ad-hoc dispatch is stored as provider adhoc with its adhoc: id', async () => {
  let input: { ticketId?: string; ticketProvider?: string } | undefined;
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string; input?: unknown };
    if (body.op === 'createRun') { input = body.input as typeof input; return json({ ok: true, result: { run: { id: 'run_test' } } }); }
    return json({ ok: true, result: body.op === 'getAdhoc' ? { task: { ...adhocTask, body: '' } } : {} });
  }) as unknown as typeof fetch;
  const a = Fastify();
  registerDispatchRoutes(a, { tickets: qualifyTickets(new MockTicketProvider()), scm: qualifyScm(new MockScmProvider()) });
  await a.ready();
  const res = await a.inject({ method: 'POST', url: `/api/tickets/${encodeURIComponent(adhocTask.id)}/dispatch`, payload: { maxCostUsd: 15 } });
  await a.close();
  assert.equal(res.statusCode, 201, res.body);
  assert.deepEqual([input?.ticketId, input?.ticketProvider], [adhocTask.id, 'adhoc']);
});

test('through the wrappers: the preview hands out qualified ticket and repository ids', async () => {
  const a = Fastify();
  registerDispatchRoutes(a, { tickets: qualifyTickets(new MockTicketProvider()), scm: qualifyScm(new ManyReposScm(manyRepos)) });
  await a.ready();
  for (const id of ['asf-1', 'mock:asf-1']) {
    const res = await a.inject({ method: 'GET', url: `/api/tickets/${encodeURIComponent(id)}/dispatch` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ticket.id, 'mock:asf-1');
    assert.deepEqual(res.json().repos.map((r: { id: string }) => r.id), manyRepos.map((r) => `mock:${r.id}`));
  }
  await a.close();
});

test('through the wrappers: a to-do\'s bare or qualified source repository is suggested by its qualified id', async () => {
  for (const sourceRepoId of ['acme/platform/api/billing', 'mock:acme/platform/api/billing']) {
    stubAdhoc({ ...adhocTask, body: '', sourceRepoId });
    const a = Fastify();
    registerDispatchRoutes(a, { tickets: qualifyTickets(new MockTicketProvider()), scm: qualifyScm(new ManyReposScm(manyRepos)) });
    await a.ready();
    const res = await a.inject({ method: 'GET', url: `/api/tickets/${encodeURIComponent(adhocTask.id)}/dispatch` });
    await a.close();
    assert.equal(res.json().suggestedRepoId, 'mock:acme/platform/api/billing');
  }
});

test('through the wrappers: the GitHub tracker reads its own native id to suggest the issue\'s repository', async () => {
  const restore = stubGithub([
    { m: 'GET', re: /\/repos\/acme\/scratch\/issues\/9$/, json: { number: 9, title: 'T', body: '', html_url: 'https://github.com/acme/scratch/issues/9', state: 'open', labels: [], assignee: null, updated_at: '2026-09-14T00:00:00Z' } },
    { m: 'GET', re: /\/repos\/acme\/scratch$/, json: { full_name: 'acme/scratch', html_url: 'https://github.com/acme/scratch', default_branch: 'main', clone_url: 'https://github.com/acme/scratch.git', id: 1, permissions: { push: true } } },
  ]);
  try {
    const a = Fastify();
    const tickets = qualifyTickets(new GithubTicketProvider({ token: 't', repos: ['acme/scratch'], bucketMap: [], apiUrl: 'https://api.github.com' }));
    const scm = qualifyScm(new GithubScmProvider({ token: 't', repos: ['acme/scratch'], apiUrl: 'https://api.github.com', graphqlUrl: 'https://api.github.com/graphql', host: 'github.com' }));
    registerDispatchRoutes(a, { tickets, scm });
    await a.ready();
    const res = await a.inject({ method: 'GET', url: `/api/tickets/${encodeURIComponent('github:acme/scratch#9')}/dispatch` });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().ticket.id, 'github:acme/scratch#9');
    assert.equal(res.json().suggestedRepoId, 'github:acme/scratch');
    await a.close();
  } finally { restore(); }
});

// --- An earlier ticket in the same epic suggests its repository ---
function stubEpicChoice(choice: Record<string, unknown> | null | 'error', seen: string[] = []) {
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string; epicId?: string };
    if (body.op === 'repoChoiceForEpic') {
      seen.push(body.epicId!);
      if (choice === 'error') return new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } });
      return json({ ok: true, result: { choice } });
    }
    return json({ ok: true, result: { workers: [] } });
  }) as unknown as typeof fetch;
  return seen;
}
const epicChoice = (repoId: string, kind: 'dispatch' | 'correction', fromRepoId: string | null = null) => ({
  id: 1, ticketProvider: 'mock', ticketId: 'asf-2', ticketKey: 'ASF-2', epicId: 'asf-1', repoId, repoConnection: null, runId: 'run_e',
  kind, fromRepoId, by: 'jon', at: new Date().toISOString() });

async function epicChild(title = 'A child') {
  const tickets = new MockTicketProvider();
  const child = await tickets.createSubtask('asf-1', { title });
  return { tickets, id: child.id };
}

test('preview suggests the repository an earlier ticket in the epic was moved to, and says from where', async () => {
  const { tickets, id } = await epicChild();
  const seen = stubEpicChoice(epicChoice('acme/platform/api/billing', 'correction', 'acme/platform/web/shared-ui'));
  const p = await previewFor(tickets, id);
  assert.deepEqual(seen, ['asf-1']);
  assert.equal(p.suggestedRepoId, 'acme/platform/api/billing');
  assert.equal(p.suggestedRepoReason, 'Moved here from acme/platform/web/shared-ui for an earlier ticket in this epic.');
});

test('preview suggests the repository an earlier ticket in the epic was dispatched to', async () => {
  const { tickets, id } = await epicChild();
  stubEpicChoice(epicChoice('acme/platform/api/billing', 'dispatch'));
  const p = await previewFor(tickets, id);
  assert.equal(p.suggestedRepoId, 'acme/platform/api/billing');
  assert.equal(p.suggestedRepoReason, 'Chosen for an earlier ticket in this epic.');
});

test('a repository the ticket names wins over the epic\'s choice', async () => {
  const { tickets, id } = await epicChild('Header overlaps in shared-ui');
  const seen = stubEpicChoice(epicChoice('acme/platform/api/billing', 'correction', 'acme/platform/web/shared-ui'));
  const p = await previewFor(tickets, id);
  assert.equal(p.suggestedRepoId, 'acme/platform/web/shared-ui');
  assert.equal(p.suggestedRepoReason, 'The ticket title mentions shared-ui.');
  assert.deepEqual(seen, [], 'the epic is not asked once a mention settled it');
});

test('the epic\'s choice is ignored when that repository is no longer connected, or the registry can\'t say', async () => {
  const { tickets, id } = await epicChild();
  stubEpicChoice(epicChoice('acme/gone', 'correction', 'acme/platform/web/shared-ui'));
  const gone = await previewFor(tickets, id);
  assert.equal(gone.suggestedRepoId, null);
  assert.equal(gone.suggestedRepoReason, null);
  stubEpicChoice('error');
  const failed = await previewFor(tickets, id);
  assert.equal(failed.suggestedRepoId, null);
  assert.equal(failed.suggestedRepoReason, null);
});

test('a dispatch records the ticket\'s epic on the run', async () => {
  const { tickets, id } = await epicChild();
  let input: { epicId?: string | null } = {};
  stubRegistry({ onCreateRun: (i) => { input = i as typeof input; } });
  const a = await app(tickets);
  const res = await a.inject({ method: 'POST', url: `/api/tickets/${id}/dispatch`, payload: {} });
  assert.equal(res.statusCode, 201);
  assert.equal(input.epicId, 'asf-1');
  await a.close();
});
