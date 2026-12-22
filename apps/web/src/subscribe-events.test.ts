import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { followRun, resetEventHub, subscribeEvents, type NotificationWritten, type QueueChange } from './api';

// A stand-in EventSource: records listeners so the test can fire frames by name.
class FakeEventSource {
  static last: FakeEventSource | null = null;
  static count = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  listeners = new Map<string, ((ev: { data: string }) => void)[]>();
  constructor(public url: string) { FakeEventSource.last = this; FakeEventSource.count++; }
  addEventListener(name: string, fn: (ev: { data: string }) => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
  fire(name: string, data: unknown) { for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) }); }
  close() { this.closed = true; }
}
(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;

// A stand-in page: a document that can be hidden and a window that can be left.
class FakeTarget {
  listeners = new Map<string, Set<() => void>>();
  addEventListener(name: string, fn: () => void) { this.listeners.set(name, (this.listeners.get(name) ?? new Set()).add(fn)); }
  dispatch(name: string) { for (const fn of this.listeners.get(name) ?? []) fn(); }
}
const doc = Object.assign(new FakeTarget(), { hidden: false });
const win = new FakeTarget();
(globalThis as { document?: unknown }).document = doc;
(globalThis as { window?: unknown }).window = win;

const tick = () => new Promise<void>((r) => queueMicrotask(r));

beforeEach(() => {
  resetEventHub();
  FakeEventSource.last = null;
  FakeEventSource.count = 0;
  doc.hidden = false;
  doc.listeners.clear();
  win.listeners.clear();
});

test('subscribeEvents: queue:changed goes to onQueue on the same stream, not to onEvent', () => {
  const events: unknown[] = [];
  const changes: QueueChange[] = [];
  const off = subscribeEvents((e) => events.push(e), undefined, { onQueue: (c) => changes.push(c) });
  const es = FakeEventSource.last!;
  assert.equal(es.url, '/api/events');
  es.fire('queue:changed', { id: 'q1', state: 'failed' });
  assert.deepEqual(changes, [{ id: 'q1', state: 'failed' }]);
  assert.deepEqual(events, []);
  es.fire('run:event', { runId: 'r1', seq: 1 });
  assert.equal(events.length, 1);
  assert.equal(changes.length, 1);
  off();
  assert.equal(es.closed, true);
});

test('subscribeEvents without onQueue ignores queue:changed', () => {
  const events: unknown[] = [];
  subscribeEvents((e) => events.push(e));
  FakeEventSource.last!.fire('queue:changed', { id: 'q1', state: 'failed' });
  assert.deepEqual(events, []);
});

test('subscribeEvents: notification goes to onNotification on the same stream, not to onEvent', () => {
  const events: unknown[] = [];
  const written: NotificationWritten[] = [];
  subscribeEvents((e) => events.push(e), undefined, { onNotification: (n) => written.push(n) });
  FakeEventSource.last!.fire('notification', { id: '7', kind: 'credential' });
  assert.deepEqual(written, [{ id: '7', kind: 'credential' }]);
  assert.deepEqual(events, []);
});

test('subscribeEvents without onNotification ignores notification', () => {
  const events: unknown[] = [];
  const written: NotificationWritten[] = [];
  subscribeEvents((e) => events.push(e));
  subscribeEvents(() => {}, undefined, { onNotification: (n) => written.push(n) });
  FakeEventSource.last!.fire('notification', { id: '7', kind: 'credential' });
  assert.deepEqual(events, []);
  assert.equal(written.length, 1, 'the subscriber that asked for it still gets it');
});

test('several subscribers share one stream; it closes when the last one leaves', () => {
  const a: unknown[] = [];
  const b: unknown[] = [];
  const offA = subscribeEvents((e) => a.push(e));
  const offB = subscribeEvents((e) => b.push(e));
  const offC = subscribeEvents(() => {});
  assert.equal(FakeEventSource.count, 1);
  const es = FakeEventSource.last!;
  es.fire('run:event', { runId: 'r1', seq: 1 });
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  offA();
  offB();
  assert.equal(es.closed, false);
  offC();
  assert.equal(es.closed, true);
  offC();
  subscribeEvents(() => {});
  assert.equal(FakeEventSource.count, 2, 'a new subscriber after that opens a fresh stream');
});

test('a subscriber that joins an open stream gets its onOpen', async () => {
  let first = 0;
  let late = 0;
  subscribeEvents(() => {}, () => first++);
  FakeEventSource.last!.onopen!();
  assert.equal(first, 1);
  subscribeEvents(() => {}, () => late++);
  assert.equal(late, 0, 'not synchronously, inside the caller');
  await tick();
  assert.equal(late, 1);
  assert.equal(first, 1);
  FakeEventSource.last!.onerror!();
  subscribeEvents(() => {}, () => late++);
  await tick();
  assert.equal(late, 1, 'not while the stream is reconnecting; its onopen will come');
});

test('one subscriber throwing does not stop the others', () => {
  const got: unknown[] = [];
  let opened = 0;
  subscribeEvents(() => { throw new Error('boom'); }, () => { throw new Error('boom'); });
  subscribeEvents((e) => got.push(e), () => opened++);
  const es = FakeEventSource.last!;
  es.onopen!();
  es.fire('run:event', { runId: 'r1', seq: 1 });
  assert.equal(opened, 1);
  assert.equal(got.length, 1);
});

test('live: a hidden tab holds no stream; shown again it reopens and onOpen re-reads', () => {
  const events: unknown[] = [];
  let loads = 0;
  subscribeEvents((e) => events.push(e), () => loads++);
  const first = FakeEventSource.last!;
  first.onopen!();
  assert.equal(loads, 1);

  doc.hidden = true;
  doc.dispatch('visibilitychange');
  assert.equal(first.closed, true);
  first.fire('run:event', { runId: 'r1', seq: 1 });
  assert.deepEqual(events, [], 'a closed stream delivers nothing');

  doc.hidden = false;
  doc.dispatch('visibilitychange');
  const second = FakeEventSource.last!;
  assert.notEqual(second, first);
  second.onopen!();
  assert.equal(loads, 2, 'the page catches up on what it missed');
  second.fire('run:event', { runId: 'r1', seq: 2 });
  assert.equal(events.length, 1, 'and updates live again');
});

test('a hidden tab subscribing opens nothing until shown', () => {
  doc.hidden = true;
  subscribeEvents(() => {});
  assert.equal(FakeEventSource.count, 0);
  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(FakeEventSource.count, 1);
});

test('pagehide closes the stream; pageshow reopens it', () => {
  let loads = 0;
  subscribeEvents(() => {}, () => loads++);
  const first = FakeEventSource.last!;
  win.dispatch('pagehide');
  assert.equal(first.closed, true);
  assert.equal(FakeEventSource.count, 1);
  win.dispatch('pageshow');
  assert.equal(FakeEventSource.count, 2);
  FakeEventSource.last!.onopen!();
  assert.equal(loads, 1);
});

test('followRun re-reads the run each time the stream opens, and still calls onOpen', async () => {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (url: unknown) => { urls.push(String(url)); return new Response(JSON.stringify({ run: { id: 'r1' } }), { status: 200, headers: { 'content-type': 'application/json' } }); }) as typeof fetch;
  try {
    let details = 0;
    let opens = 0;
    const off = followRun('r1', () => {}, () => details++, () => opens++);
    FakeEventSource.last!.onopen!();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(details, 1);
    assert.equal(opens, 1);

    doc.hidden = true;
    doc.dispatch('visibilitychange');
    doc.hidden = false;
    doc.dispatch('visibilitychange');
    FakeEventSource.last!.onopen!();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(details, 2, 'a run page shown again catches up');
    assert.equal(opens, 2);
    assert.ok(urls.every((u) => u.includes('/runs/r1')));
    off();
  } finally { globalThis.fetch = realFetch; }
});
