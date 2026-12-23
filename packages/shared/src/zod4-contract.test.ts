import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamTemplateSchema, DEFAULT_GATES } from './team.js';
import { pipelineStagesSchema } from './pipeline.js';
import { resolve, SettingError } from './settings.js';
import { runContextSchema } from './context.js';
import { createRunInputSchema, appendEventInputSchema } from './registry-rpc.js';

/**
 * What the shared schemas accept, refuse and fill in, pinned so a Zod major
 * upgrade (#182) cannot change it unnoticed. Asserts outcomes, paths and issue
 * codes — never Zod's own message text, which is allowed to change. Where Zod 3
 * and 4 name an issue differently (an enum value, an unknown record key) only
 * the path, or only the refusal, is pinned.
 */

const issues = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; code: string }[] } }) =>
  (r.error?.issues ?? []).map((i) => ({ path: i.path, code: i.code }));

const minimalTeam = { name: 't', roles: [{ role: 'planner' }] };
const minimalTeamParsed = {
  name: 't',
  roles: [{ role: 'planner', runtime: 'claude-code', model: null, effort: null, writes: false, input: null, output: null, skill: null, maxCostUsd: null }],
  loop: null,
  gates: DEFAULT_GATES,
  maxCostUsd: 15,
  mergeEnabled: true,
};

test('team: a minimal template parses with every default filled in', () => {
  assert.deepEqual(teamTemplateSchema.parse(minimalTeam), minimalTeamParsed);
});

test('team: empty roles, a bad gate mode and a negative cost are refused', () => {
  const empty = teamTemplateSchema.safeParse({ ...minimalTeam, roles: [] });
  assert.equal(empty.success, false);
  assert.deepEqual(issues(empty), [{ path: ['roles'], code: 'too_small' }]);

  const badGate = teamTemplateSchema.safeParse({ ...minimalTeam, gates: { after_plan: { mode: 'sometimes' } } });
  assert.equal(badGate.success, false);
  assert.deepEqual(issues(badGate).map((i) => i.path), [['gates', 'after_plan', 'mode']]);

  const negative = teamTemplateSchema.safeParse({ ...minimalTeam, maxCostUsd: -1 });
  assert.equal(negative.success, false);
  assert.deepEqual(issues(negative), [{ path: ['maxCostUsd'], code: 'too_small' }]);

  const negativeRole = teamTemplateSchema.safeParse({ ...minimalTeam, roles: [{ role: 'planner', maxCostUsd: -1 }] });
  assert.equal(negativeRole.success, false);
  assert.deepEqual(issues(negativeRole), [{ path: ['roles', 0, 'maxCostUsd'], code: 'too_small' }]);
});

test('team: mutating parsed gates leaves DEFAULT_GATES alone', () => {
  const before = structuredClone(DEFAULT_GATES);
  const team = teamTemplateSchema.parse(minimalTeam);
  team.gates.before_merge = { mode: 'auto' };
  team.gates.extra = { mode: 'notify' };
  delete team.gates.after_plan;
  // The gate objects inside must not be shared either.
  teamTemplateSchema.parse(minimalTeam).gates.after_plan!.mode = 'auto';
  assert.deepEqual(DEFAULT_GATES, before);
  assert.deepEqual(teamTemplateSchema.parse(minimalTeam).gates, before);
});

test('pipeline: {} and a partial stage config parse; an unknown stage is refused', () => {
  assert.deepEqual(pipelineStagesSchema.parse({}), {});
  assert.deepEqual(pipelineStagesSchema.parse(undefined), {});
  assert.deepEqual(pipelineStagesSchema.parse({ plan: { gate: 'auto' } }), { plan: { enabled: true, gate: 'auto' } });
  assert.deepEqual(pipelineStagesSchema.parse({ merge: { enabled: false } }), { merge: { enabled: false, gate: 'required' } });
  assert.equal(pipelineStagesSchema.safeParse({ bogus: { gate: 'auto' } }).success, false);
  const badGate = pipelineStagesSchema.safeParse({ plan: { gate: 'sometimes' } });
  assert.equal(badGate.success, false);
  assert.deepEqual(issues(badGate).map((i) => i.path), [['plan', 'gate']]);
});

test('settings: PIPELINE_STAGES and MODEL_CATALOG_EXTRA resolve valid values and refuse invalid ones', () => {
  assert.deepEqual(resolve('PIPELINE_STAGES', {}, {}), {});
  assert.deepEqual(resolve('PIPELINE_STAGES', {}, { PIPELINE_STAGES: { plan: { gate: 'auto' } } }), { plan: { gate: 'auto' } });
  assert.throws(() => resolve('PIPELINE_STAGES', {}, { PIPELINE_STAGES: '{not json' }), (e: unknown) => e instanceof SettingError);

  const extra = {
    providers: [{ id: 'ds', kind: 'openai-compatible', baseUrl: 'https://api.example.test' }],
    models: [{ id: 'ds-chat', tier: 'fast', providerId: 'ds', runtimes: ['codex'], rate: { inputPerM: 0.1, outputPerM: 0.2 } }],
  };
  assert.deepEqual(resolve('MODEL_CATALOG_EXTRA', {}, { MODEL_CATALOG_EXTRA: extra }), extra);
  assert.deepEqual(resolve('MODEL_CATALOG_EXTRA', {}, {}), {});
  assert.throws(
    () => resolve('MODEL_CATALOG_EXTRA', {}, { MODEL_CATALOG_EXTRA: { models: [{ id: 'x', tier: 'huge', providerId: 'ds', runtimes: [] }] } }),
    (e: unknown) => e instanceof SettingError && (e as Error).message === 'MODEL_CATALOG_EXTRA: models item 1 tier must be one of fast, balanced, max; models item 1 runtimes needs at least 1 item',
  );
});

test('context: auths set for one provider only parses, the rest stay absent', () => {
  const payload = {
    runId: 'run_1',
    ticket: { id: 't1', key: 'ASF-1', title: 'T', body: '', url: 'http://x' },
    repo: null,
    cloneCredential: null,
    auth: { providerKind: 'anthropic', mode: 'oauth-token', credential: 'x' },
  };
  assert.deepEqual(runContextSchema.parse(payload).auths, {});
  const openai = { providerKind: 'openai', mode: 'api-key', credential: 'k' };
  const ctx = runContextSchema.parse({ ...payload, auths: { openai } });
  assert.deepEqual(ctx.auths, { openai });
  assert.deepEqual(Object.keys(ctx.auths), ['openai']);
  const badMode = runContextSchema.safeParse({ ...payload, auths: { openai: { ...openai, mode: 'oauth-token' } } });
  assert.equal(badMode.success, false);
  assert.deepEqual(issues(badMode), [{ path: ['auths', 'openai', 'mode'], code: 'custom' }]);
});

test('dispatch: createRunInputSchema fills repoId, dispatchedBy and epicId with null', () => {
  const input = createRunInputSchema.parse({
    ticketId: 't1', ticketKey: 'ASF-1', ticketProvider: 'jira', team: minimalTeam, gates: {}, maxCostUsd: 5,
  });
  assert.equal(input.repoId, null);
  assert.equal(input.dispatchedBy, null);
  assert.equal(input.epicId, null);
  assert.deepEqual(input.team, minimalTeamParsed);
});

test('dispatch: appendEventInputSchema defaults payload to {} and refuses a non-object payload', () => {
  const ev = appendEventInputSchema.parse({ runId: 'r', kind: 'run:queued', source: 'orchestrator' });
  assert.deepEqual(ev, { runId: 'r', taskId: null, kind: 'run:queued', source: 'orchestrator', payload: {} });
  assert.deepEqual(appendEventInputSchema.parse({ ...ev, payload: { a: 1, b: { c: [2] } } }).payload, { a: 1, b: { c: [2] } });
  for (const payload of ['x', 1, [1], null]) {
    const r = appendEventInputSchema.safeParse({ ...ev, payload });
    assert.equal(r.success, false, `payload ${JSON.stringify(payload)}`);
    assert.deepEqual(issues(r), [{ path: ['payload'], code: 'invalid_type' }]);
  }
});

test('stored rows: an older saved team and saved settings still parse', () => {
  // A team saved before effort/skill/mergeEnabled/reviewTarget existed.
  const older = JSON.parse('{"name":"standard","roles":[{"role":"planner","runtime":"claude-code","model":"claude-opus-4-8","writes":false,"input":null,"output":"plan.md"},{"role":"implementer","writes":true,"input":"plan.md"}],"loop":{"onReviewFail":"implementer","maxIterations":2},"gates":{"after_plan":{"mode":"required","timeoutHours":12},"before_merge":{"mode":"required"}},"maxCostUsd":10}');
  assert.deepEqual(teamTemplateSchema.parse(older), {
    name: 'standard',
    roles: [
      { role: 'planner', runtime: 'claude-code', model: 'claude-opus-4-8', effort: null, writes: false, input: null, output: 'plan.md', skill: null, maxCostUsd: null },
      { role: 'implementer', runtime: 'claude-code', model: null, effort: null, writes: true, input: 'plan.md', output: null, skill: null, maxCostUsd: null },
    ],
    loop: { onReviewFail: 'implementer', maxIterations: 2 },
    gates: { after_plan: { mode: 'required', timeoutHours: 12 }, before_merge: { mode: 'required' } },
    maxCostUsd: 10,
    mergeEnabled: true,
  });

  const withNull = teamTemplateSchema.parse({ ...older, reviewTarget: null });
  assert.equal(withNull.reviewTarget, null);
  const reviewTarget = { url: 'https://example.test/o/r/pull/7', number: 7, headBranch: 'feat', baseBranch: 'main', fetchRef: 'refs/pull/7/head' };
  assert.deepEqual(teamTemplateSchema.parse({ ...older, reviewTarget }).reviewTarget, reviewTarget);

  const savedStages = JSON.parse('{"plan":{"enabled":true,"gate":"required"},"test":{"enabled":false,"gate":"auto"},"merge":{"enabled":true,"gate":"notify"}}');
  assert.deepEqual(pipelineStagesSchema.parse(savedStages), savedStages);
  assert.deepEqual(resolve('PIPELINE_STAGES', {}, { PIPELINE_STAGES: savedStages }), savedStages);
});
