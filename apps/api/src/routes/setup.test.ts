import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { TicketProvider, ScmProvider } from '@asf/shared';
import { registerSetupRoutes, __resetSetupCaches, type SetupStatus } from './setup.js';
import { registerAdminRoutes } from './admin.js';
import { loadOrgSettings } from '../settings.js';
import { TicketSet } from '../providers/tickets/set.js';
import { ScmSet } from '../providers/scm/set.js';

// The setup-status route aggregates the two provider preflights, the agent-auth
// describe, and two registry RPCs (listFleet, listRuns). Stub the registry HTTP
// layer (mirrors admin.test.ts) and drive the providers with fake registries.
const realFetch = global.fetch;
const ENV_KEYS = ['RUNTIME_DEFAULT_IMPLEMENTER', 'TICKET_PROVIDER', 'TICKET_PROVIDERS', 'SCM_PROVIDER', 'AGENT_AUTH_MODE', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'AUTH_MODE'] as const;
afterEach(() => {
  global.fetch = realFetch;
  __resetSetupCaches(); // the preflight cache is module-level and time-based; reset between tests
  for (const k of ENV_KEYS) delete process.env[k];
});

/** Stub the registry so listFleet/listRuns/getOrgSecret return controllable results. */
type PreflightStub = { kind: string; ok: boolean; reason?: string };
function stubRegistry(opts: { workers?: { id: string; authMode: string | null; preflight?: PreflightStub[]; runtimes?: string[] }[]; succeededRuns?: number; org?: Record<string, unknown> } = {}) {
  const org = opts.org ?? {};
  const workers = (opts.workers ?? []).map((w) => ({
    id: w.id, host: 'h', runtimes: w.runtimes ?? ['claude-code'], authMode: w.authMode, maxConcurrent: 1, running: 0, lastHeartbeat: new Date().toISOString(),
    ...(w.preflight ? { preflight: w.preflight.map((p) => ({ installed: true, checkedAt: new Date().toISOString(), ...p })) } : {}),
  }));
  const runs = Array.from({ length: opts.succeededRuns ?? 0 }, (_, i) => ({ id: `run_${i}` }));
  global.fetch = (async (_url: string, init?: { body?: string }) => {
    const body = JSON.parse((init?.body as string) ?? '{}') as { op: string; key?: string; value?: unknown };
    let result: unknown = { ok: true };
    if (body.op === 'listFleet') result = { workers, capacity: workers.length, running: 0 };
    else if (body.op === 'listRuns') result = { runs, total: runs.length };
    else if (body.op === 'getOrgSettings') result = { settings: { ...org } };
    else if (body.op === 'putOrgSetting') org[body.key!] = body.value;
    else if (body.op === 'deleteOrgSetting') delete org[body.key!];
    else if (body.op === 'getOrgSecret') result = { value: '' };
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

function fakeProvider(kind: string, preflight: TicketProvider['preflight']): TicketProvider {
  return {
    kind: kind as TicketProvider['kind'], preflight,
    capabilities() { return { subtasks: false, priority: false, links: false, transitions: false, assignable: false, boards: false, sprints: false, statuses: false }; },
    async list() { return { tickets: [] }; },
    async get() { throw new Error('nope'); },
    async update() { throw new Error('nope'); },
    async createSubtask() { throw new Error('nope'); },
    async addLink() {}, async comment() { return { commentId: 'c' }; },
    async listComments() { return []; }, async transitions() { return []; },
    async transition() {}, async assign() {},
    async listScopes() { return []; }, async listSprints() { return []; }, async listStatuses() { return []; },
  };
}

function fakeScm(kind: string, preflight: ScmProvider['preflight']): ScmProvider {
  return {
    kind: kind as ScmProvider['kind'], preflight,
    async searchRepos() { return []; },
    async getRepo() { throw new Error('nope'); },
    async cloneCredential() { return { url: 'mock://clone' }; },
    async openChangeRequest() { throw new Error('nope'); },
    async listChangeRequests() { return []; },
    async getChangeRequest() { throw new Error('nope'); },
    async listReviewComments() { return []; },
    async replyToThread() {},
    async comment() {}, async markReady() {}, async merge() {},
  };
}

async function app(tickets: TicketSet, scm: ScmSet) {
  const a = Fastify();
  registerSetupRoutes(a, { tickets, scm });
  await a.ready();
  return a;
}

const ticketSet = (connections: string[], preflight: TicketProvider['preflight']) => new TicketSet(async (k) => fakeProvider(k, preflight), () => connections);
const scmSet = (connections: string[], preflight: ScmProvider['preflight']) => new ScmSet(async (k) => fakeScm(k, preflight), () => connections);
const okTickets = () => ticketSet(['jira'], async () => ({ ok: true, identity: 'me@example.com' }));
const okScm = () => scmSet(['github'], async () => ({ ok: true, identity: 'octocat' }));
const status = (json: unknown) => json as SetupStatus;
const item = (s: SetupStatus, id: string) => s.items.find((i) => i.id === id)!;

test('all-mock: provider items are not done and setup is incomplete', async () => {
  stubRegistry();
  // No provider env set -> cfg resolves the 'mock' default, no env pin.
  const a = await app(
    ticketSet(['mock'], async () => ({ ok: true, identity: 'x' })),
    scmSet(['mock'], async () => ({ ok: true, identity: 'x' })),
  );
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  assert.equal(res.statusCode, 200);
  const s = status(res.json());
  assert.equal(item(s, 'ticket').done, false);
  assert.equal(item(s, 'scm').done, false);
  assert.match(item(s, 'ticket').reason!, /sample tickets/i);
  assert.equal(item(s, 'ticket').link, '/settings#tickets', 'links to the question, not the retired /providers page');
  assert.equal(item(s, 'scm').link, '/settings#code');
  assert.equal(item(s, 'worker').link, '/workers');
  assert.equal(item(s, 'ticket').envPinned, false);
  assert.equal(s.complete, false);
  await a.close();
});

test('providers configured and passing preflight: items done with the resolved identity', async () => {
  stubRegistry();
  process.env.TICKET_PROVIDER = 'jira';
  process.env.SCM_PROVIDER = 'github';
  const a = await app(okTickets(), okScm());
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  const s = status(res.json());
  assert.equal(item(s, 'ticket').done, true);
  assert.equal(item(s, 'ticket').identity, 'me@example.com');
  assert.equal(item(s, 'scm').done, true);
  assert.equal(item(s, 'scm').identity, 'octocat');
  await a.close();
});

test('a provider env-pinned to mock is flagged blocked-from-UI', async () => {
  stubRegistry();
  process.env.TICKET_PROVIDER = 'mock';
  const a = await app(
    ticketSet(['mock'], async () => ({ ok: true, identity: 'x' })),
    okScm(),
  );
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  const s = status(res.json());
  const ticket = item(s, 'ticket');
  assert.equal(ticket.done, false);
  assert.equal(ticket.envPinned, true);
  assert.match(ticket.reason!, /Pinned to mock by the environment/);
  await a.close();
});

test('item 6 is done once any run has succeeded', async () => {
  stubRegistry({ succeededRuns: 1 });
  const a = await app(okTickets(), okScm());
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  const s = status(res.json());
  assert.equal(item(s, 'first-run').done, true);
  await a.close();
});

test('worker item matches a live worker on the current auth mode', async () => {
  process.env.AGENT_AUTH_MODE = 'api-key';
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  stubRegistry({ workers: [{ id: 'w1', authMode: 'api-key' }] });
  const a = await app(okTickets(), okScm());
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  const s = status(res.json());
  assert.equal(item(s, 'worker').done, true);
  assert.match(item(s, 'worker').reason!, /w1/);
  await a.close();
});

test('a worker on the wrong auth mode is reported as a mismatch, not done', async () => {
  process.env.AGENT_AUTH_MODE = 'api-key';
  stubRegistry({ workers: [{ id: 'w1', authMode: 'oauth-token' }] });
  const a = await app(okTickets(), okScm());
  const res = await a.inject({ method: 'GET', url: '/api/setup/status' });
  const s = status(res.json());
  assert.equal(item(s, 'worker').done, false);
  assert.match(item(s, 'worker').reason!, /not api-key/);
  await a.close();
});

const apiKeyMode = () => { process.env.AGENT_AUTH_MODE = 'api-key'; process.env.ANTHROPIC_API_KEY = 'sk-test'; };
const workerItem = async (): Promise<SetupStatus['items'][number]> => {
  const a = await app(okTickets(), okScm());
  const s = status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json());
  await a.close();
  return item(s, 'worker');
};

test('M9: a matching worker whose Claude check fails is not ready: the reason names the worker and its preflight reason', async () => {
  apiKeyMode();
  const why = 'Google login on worker w1 stopped working (expired or revoked).';
  stubRegistry({ workers: [{ id: 'w1', authMode: 'api-key', preflight: [{ kind: 'claude-code', ok: false, reason: why }] }] });
  const w = await workerItem();
  assert.equal(w.done, false);
  assert.match(w.reason!, /w1/);
  assert.ok(w.reason!.includes(why), w.reason!);
  assert.doesNotMatch(w.reason!, /ready to run/);
  assert.equal(w.link, '/workers');
});

test('M9: the same worker with its Claude check ok is done', async () => {
  apiKeyMode();
  stubRegistry({ workers: [{ id: 'w1', authMode: 'api-key', preflight: [{ kind: 'claude-code', ok: true }] }] });
  const w = await workerItem();
  assert.equal(w.done, true);
  assert.match(w.reason!, /w1/);
});

test('M9: a failing check of another runtime, or an older worker with no preflight, does not block the worker item', async () => {
  apiKeyMode();
  stubRegistry({ workers: [{ id: 'w1', authMode: 'api-key', preflight: [{ kind: 'codex', ok: false, reason: 'no OpenAI key' }, { kind: 'claude-code', ok: true }] }] });
  assert.equal((await workerItem()).done, true);
  __resetSetupCaches();
  stubRegistry({ workers: [{ id: 'old', authMode: 'api-key' }] });
  assert.equal((await workerItem()).done, true);
});

test('M9: one healthy worker is enough when another matching worker has an expired login', async () => {
  apiKeyMode();
  stubRegistry({ workers: [
    { id: 'down', authMode: 'api-key', preflight: [{ kind: 'claude-code', ok: false, reason: 'login expired' }] },
    { id: 'up', authMode: 'api-key', preflight: [{ kind: 'claude-code', ok: true }] },
  ] });
  const w = await workerItem();
  assert.equal(w.done, true);
  assert.match(w.reason!, /up/);
});

test('M9: a failing worker on a different auth mode is still reported as the mode mismatch', async () => {
  process.env.AGENT_AUTH_MODE = 'api-key';
  stubRegistry({ workers: [{ id: 'w1', authMode: 'oauth-token', preflight: [{ kind: 'claude-code', ok: false, reason: 'expired' }] }] });
  const w = await workerItem();
  assert.equal(w.done, false);
  assert.match(w.reason!, /not api-key/);
});

test('M9: team on OpenAI, a worker offering codex whose codex check is ok:false is not ready; an ok one is', async () => {
  process.env.RUNTIME_DEFAULT_IMPLEMENTER = 'codex';
  stubRegistry({ workers: [{ id: 'w1', authMode: 'api-key', runtimes: ['claude-code', 'codex'], preflight: [{ kind: 'codex', ok: false, reason: 'OpenAI key rejected' }] }] });
  const w = await workerItem();
  assert.equal(w.done, false);
  assert.doesNotMatch(w.reason!, /ready to run/);
  __resetSetupCaches();
  stubRegistry({ workers: [
    { id: 'bad', authMode: 'api-key', runtimes: ['codex'], preflight: [{ kind: 'codex', ok: false, reason: 'OpenAI key rejected' }] },
    { id: 'good', authMode: 'api-key', runtimes: ['codex'], preflight: [{ kind: 'codex', ok: true }] },
  ] });
  const ok = await workerItem();
  assert.equal(ok.done, true);
  assert.match(ok.reason!, /good/);
  assert.match(ok.reason!, /OpenAI/);
});

// Anthropic's terms: one Claude subscription must not serve several operators.
const asOperator = { 'x-goog-authenticated-user-email': 'accounts.google.com:ada@example.com' };

test('a subscription token on a multi-operator factory carries a terms warning', async () => {
  process.env.AGENT_AUTH_MODE = 'oauth-token';
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat-test';
  process.env.AUTH_MODE = 'header';
  stubRegistry();
  const a = await app(okTickets(), okScm());
  const res = await a.inject({ method: 'GET', url: '/api/setup/status', headers: asOperator });
  const ai = item(status(res.json()), 'agent-auth');
  assert.equal(ai.done, true, 'a warning never blocks setup');
  assert.match(ai.warning ?? '', /personal use/);
  await a.close();
});

test('no terms warning for a single operator, or for an API key with several', async () => {
  for (const [mode, authMode] of [['oauth-token', 'none'], ['api-key', 'header']] as const) {
    process.env.AGENT_AUTH_MODE = mode;
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'sk-ant-oat-test';
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.AUTH_MODE = authMode;
    stubRegistry();
    const a = await app(okTickets(), okScm());
    const res = await a.inject({ method: 'GET', url: '/api/setup/status', headers: asOperator });
    assert.equal(item(status(res.json()), 'agent-auth').warning, undefined, `${mode} + ${authMode}`);
    await a.close();
  }
});

test('a configured provider whose token is rejected is flagged credential-rejected, with the plain reason', async () => {
  stubRegistry();
  process.env.TICKET_PROVIDER = 'github';
  process.env.SCM_PROVIDER = 'github';
  const reason = 'GitHub rejected the saved access token (401). It was revoked, has expired, or was mistyped: create a new one and paste it in Settings.';
  const a = await app(
    ticketSet(['github'], async () => ({ ok: false, reason, credentialRejected: true })),
    scmSet(['github'], async () => ({ ok: false, reason: 'GitHub can’t find the repository' })),
  );
  const s = status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json());
  assert.equal(item(s, 'ticket').problem, 'credential-rejected');
  assert.equal(item(s, 'ticket').reason, reason);
  assert.equal(item(s, 'scm').problem, 'connection-failed');
  await a.close();
});

test('a mock (unconfigured) provider carries no problem flag', async () => {
  stubRegistry();
  const a = await app(
    ticketSet(['mock'], async () => ({ ok: true, identity: 'x' })),
    scmSet(['mock'], async () => ({ ok: true, identity: 'x' })),
  );
  const s = status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json());
  assert.equal(item(s, 'ticket').problem, undefined);
  assert.equal(item(s, 'scm').problem, undefined);
  await a.close();
});

test('several trackers: jira ok + github rejected is not done; the reason names GitHub and the problem is credential-rejected', async () => {
  stubRegistry();
  const a = await app(
    new TicketSet(async (k) => fakeProvider(k, async () => (k === 'github'
      ? { ok: false, reason: 'token rejected', credentialRejected: true }
      : { ok: true, identity: 'me@example.com' })), () => ['jira', 'github']),
    okScm(),
  );
  const t = item(status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json()), 'ticket');
  assert.equal(t.done, false);
  assert.equal(t.reason, 'GitHub: token rejected');
  assert.equal(t.problem, 'credential-rejected');
  assert.deepEqual(t.connections, [
    { connection: 'jira', ok: true, identity: 'me@example.com', reason: 'Connected as me@example.com' },
    { connection: 'github', ok: false, reason: 'token rejected' },
  ]);
  await a.close();
});

test('one TICKET_PROVIDER: one connection, and the same reason and identity as before', async () => {
  stubRegistry();
  process.env.TICKET_PROVIDER = 'jira';
  const a = await app(new TicketSet(async (k) => fakeProvider(k, async () => ({ ok: true, identity: 'me@example.com' }))), okScm());
  const t = item(status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json()), 'ticket');
  assert.equal(t.done, true);
  assert.equal(t.reason, 'Connected as me@example.com');
  assert.equal(t.identity, 'me@example.com');
  assert.equal(t.problem, undefined);
  assert.deepEqual(t.connections, [{ connection: 'jira', ok: true, identity: 'me@example.com', reason: 'Connected as me@example.com' }]);
  await a.close();
});

test('#177: a skipped repository rides on its connection; the connection stays done', async () => {
  stubRegistry();
  process.env.TICKET_PROVIDER = 'github';
  process.env.SCM_PROVIDER = 'github';
  const skipped = [{ repo: 'acme/gone', reason: 'GitHub can’t find acme/gone.' }];
  const a = await app(
    ticketSet(['github'], async () => ({ ok: true, identity: 'octocat', skipped })),
    scmSet(['github'], async () => ({ ok: true, identity: 'octocat' })),
  );
  const s = status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json());
  assert.equal(item(s, 'ticket').done, true);
  assert.equal(item(s, 'ticket').problem, undefined);
  assert.deepEqual(item(s, 'ticket').connections, [{ connection: 'github', ok: true, identity: 'octocat', reason: 'Connected as octocat', skipped }]);
  assert.deepEqual(item(s, 'scm').connections, [{ connection: 'github', ok: true, identity: 'octocat', reason: 'Connected as octocat' }], 'nothing skipped: no key');
  await a.close();
});

test('hot-swap: PUT TICKET_PROVIDERS lists both trackers; DELETE drops back to one', async () => {
  stubRegistry({ org: { TICKET_PROVIDER: 'jira' } });
  await loadOrgSettings();
  try {
    const tickets = new TicketSet(async (k) => fakeProvider(k, async () => ({ ok: true, identity: `${k}-me` })));
    const scm = okScm();
    const a = Fastify();
    registerSetupRoutes(a, { tickets, scm });
    registerAdminRoutes(a, { ticketSet: tickets, scmSet: scm });
    await a.ready();
    const connections = async () => item(status((await a.inject({ method: 'GET', url: '/api/setup/status' })).json()), 'ticket').connections?.map((c) => c.connection);
    assert.deepEqual(await connections(), ['jira']);
    assert.equal((await a.inject({ method: 'PUT', url: '/api/settings/TICKET_PROVIDERS', payload: { value: 'jira,github' } })).statusCode, 200);
    assert.deepEqual(await connections(), ['jira', 'github']);
    assert.equal((await a.inject({ method: 'DELETE', url: '/api/settings/TICKET_PROVIDERS' })).statusCode, 200);
    assert.deepEqual(await connections(), ['jira']);
    await a.close();
  } finally {
    stubRegistry();
    await loadOrgSettings();
  }
});
