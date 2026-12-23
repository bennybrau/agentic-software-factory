import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { plainIssue, plainIssues } from './zod-text.js';
import { createRecurringTaskInputSchema } from './recurring.js';

const refuse = (schema: z.ZodType, value: unknown, opts?: Parameters<typeof plainIssues>[1]) => {
  const r = schema.safeParse(value);
  assert.equal(r.success, false);
  return plainIssues(r.error!.issues, opts);
};

const schema = z.object({
  title: z.string().trim().min(1).max(5),
  tags: z.array(z.string()).min(2).max(3),
  count: z.number().int().min(2).max(9),
  kind: z.enum(['daily', 'weekly']),
  on: z.boolean(),
  id: z.string().regex(/^[a-z]+$/, 'use lower-case letters'),
  url: z.string().url(),
}).partial();

test('each kind of issue reads as a plain sentence', () => {
  const cases: Array<[unknown, string]> = [
    [{ title: '  ' }, 'title is required'],
    [{ title: 'too long' }, 'title can have at most 5 characters'],
    [{ title: 7 }, 'title must be text'],
    [{ tags: 5 }, 'tags must be a list'],
    [{ tags: ['a'] }, 'tags needs at least 2 items'],
    [{ tags: ['a', 'b', 'c', 'd'] }, 'tags can have at most 3 items'],
    [{ count: 'x' }, 'count must be a number'],
    [{ count: 1.5 }, 'count must be a whole number'],
    [{ count: 1 }, 'count must be at least 2'],
    [{ count: 10 }, 'count must be at most 9'],
    [{ kind: 'monthly' }, 'kind must be one of daily, weekly'],
    [{ on: 'yes' }, 'on must be true or false'],
    [{ url: 'nope' }, 'url is not valid'],
  ];
  for (const [value, want] of cases) assert.equal(refuse(schema, value), want, JSON.stringify(value));
});

test('an unknown field is named', () => {
  const strict = z.object({ members: z.object({ name: z.string().optional() }).strict() });
  assert.equal(refuse(strict, { members: { nmae: 'x' } }), 'members has an unknown field: nmae');
  assert.equal(refuse(strict, { members: { a: 1, b: 2 } }), 'members has unknown fields: a, b');
});

test('exact lengths and open number limits', () => {
  assert.equal(refuse(z.object({ code: z.string().length(3) }), { code: 'ab' }), 'code must have exactly 3 characters');
  assert.equal(refuse(z.object({ code: z.string().length(3) }), { code: 'abcd' }), 'code must have exactly 3 characters');
  assert.equal(refuse(z.object({ n: z.number().gt(2) }), { n: 2 }), 'n must be more than 2');
  assert.equal(refuse(z.object({ n: z.number().lt(9) }), { n: 9 }), 'n must be less than 9');
});

test('a missing field is required', () => {
  assert.equal(refuse(z.object({ title: z.string() }), {}), 'title is required');
});

test('a hand-written message is kept, after its field', () => {
  assert.equal(refuse(schema, { id: 'A1' }), 'id: use lower-case letters');
});

test('a discriminated union names the kinds it takes', () => {
  const r = createRecurringTaskInputSchema.safeParse({ title: 'x', repoId: '1', timezone: 'UTC', schedule: { kind: 'yearly' } });
  assert.equal(plainIssues(r.error!.issues), 'schedule.kind must be one of daily, weekly, monthly');
});

test('a list item is counted from 1, after the name of the list', () => {
  assert.equal(refuse(z.array(z.number()), [1, 'b'], { name: 'roles' }), 'roles item 2 must be a number');
  assert.equal(refuse(z.object({ files: z.array(z.object({ path: z.string() })) }), { files: [{}] }), 'files item 1 path is required');
});

test('an issue about the whole value names the body, or what it is called', () => {
  assert.equal(refuse(schema, 5), 'body must be an object');
  assert.equal(refuse(schema, 5, { whole: 'the file' }), 'the file must be an object');
  assert.equal(refuse(z.string().min(1), '', { name: 'path' }), 'path is required');
});

test('several issues are joined with "; "; plainIssue gives one', () => {
  const r = z.object({ title: z.string(), on: z.boolean() }).safeParse({ on: 1 });
  assert.equal(plainIssues(r.error!.issues), 'title is required; on must be true or false');
  assert.equal(plainIssue(r.error!.issues[0]), 'title is required');
});
