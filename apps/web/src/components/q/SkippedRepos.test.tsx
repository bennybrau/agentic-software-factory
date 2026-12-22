import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skippedLines } from './SkippedRepos';
import type { SetupItem } from '../../api';

const GONE = { repo: 'acme/gone', reason: 'GitHub can’t find acme/gone. It was renamed, deleted or made private, or the token can’t see it.' };
const row = (id: string, connections: SetupItem['connections']): SetupItem => ({ id, title: id, done: true, link: `/settings#${id}`, connections });

test('a skipped repository is named with its host and reason', () => {
  const lines = skippedLines([row('ticket', [{ connection: 'github', ok: true, skipped: [GONE] }]), row('scm', [{ connection: 'github', ok: true }])]);
  assert.deepEqual(lines.map(({ repo, host, reason }) => ({ repo, host, reason })), [{ repo: 'acme/gone', host: 'GitHub', reason: GONE.reason }]);
});

test('a repository skipped for both tickets and code is said once', () => {
  const both = [row('ticket', [{ connection: 'github', ok: true, skipped: [GONE] }]), row('scm', [{ connection: 'github', ok: true, skipped: [{ ...GONE, reason: 'other words' }] }])];
  assert.equal(skippedLines(both).length, 1);
  const twoHosts = [row('scm', [{ connection: 'github', ok: true, skipped: [GONE] }, { connection: 'gitlab', ok: true, skipped: [GONE] }])];
  assert.deepEqual(skippedLines(twoHosts).map((l) => l.host), ['GitHub', 'GitLab'], 'the same path on two hosts is two repositories');
});

test('nothing skipped: no lines, so no note', () => {
  assert.deepEqual(skippedLines([row('ticket', [{ connection: 'jira', ok: true }]), row('scm', undefined), row('worker', undefined)]), []);
});
