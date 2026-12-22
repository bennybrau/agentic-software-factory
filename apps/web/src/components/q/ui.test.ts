import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkResultText } from './ui';

const GONE = { repo: 'acme/gone', reason: 'GitHub can’t find acme/gone. It was renamed, deleted or made private, or the token can’t see it.' };

test('a passing check that left a repository out names it with its reason', () => {
  assert.deepEqual(checkResultText({ ok: true, identity: 'octo', skipped: [GONE] }),
    { ok: true, text: `Connected as octo. Left out: acme/gone (${GONE.reason})` });
});

test('nothing skipped: just who we connected as', () => {
  assert.deepEqual(checkResultText({ ok: true, identity: 'octo' }), { ok: true, text: 'Connected as octo' });
  assert.deepEqual(checkResultText({ ok: true, skipped: [] }), { ok: true, text: 'Connected' });
});

test('a failed check says why, never what was left out', () => {
  assert.deepEqual(checkResultText({ ok: false, code: 'all_skipped', reason: GONE.reason, skipped: [GONE] }), { ok: false, text: GONE.reason });
  assert.deepEqual(checkResultText({ ok: false, reason: 'GitHub GET /user → 401: Bad credentials' }),
    { ok: false, text: 'The token or key was rejected. Check you copied all of it and it has the right access.' });
});
