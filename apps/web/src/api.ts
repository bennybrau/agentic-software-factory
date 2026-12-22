import type { CreateRecurringTaskInput, RecurringTask, UpdateRecurringTaskInput, SplitFamilyWire, AdhocLimits, AdhocTask, AdhocFileInput, ActiveThemeWire, ThemeSummaryWire, ThemeImageRef, ArtifactWire, ArtifactVersionWire, TaskProgressWire, GateWire, RunMessageWire, Run, RunTask, RunEvent, SettingView, FleetWire, TodayWire, WorkQueueEntry, NotificationWire, TicketScope, TicketSprint, LocalWorkerStatus, UpdateStatus, ThirdPartySkill, SkillRole, VertexCheckState, OllamaSource, OllamaModelsResult, OllamaCheck, HiveBriefFactView, ReviewThread } from '@asf/shared';

export interface TicketRow { id: string; key: string; title: string; bucket: string; priority: number | null; status: string; url: string; body: string; updatedAt?: string; connection?: string; }
/** How one tracker answered a ticket list: listed, or failed with its reason (the others still list). */
export interface TicketSourceRow { connection: string; ok: boolean; reason?: string }

/** `?a=1&b=2` from the pairs that have a value, '' when none do. */
const query = (pairs: Array<[string, string | undefined]>) => {
  const s = pairs.filter((p): p is [string, string] => Boolean(p[1])).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return s ? `?${s}` : '';
};
export interface RunDetail { run: Run; tasks: RunTask[]; gates: GateWire[]; artifacts: ArtifactWire[]; artifactVersions?: ArtifactVersionWire[]; taskProgress?: Record<string, TaskProgressWire>; messages?: RunMessageWire[]; split?: SplitFamilyWire | null;
  /** The schedule that created this run's ad-hoc task (#188); title is null once the schedule is deleted. */
  recurring?: { id: string; title: string | null } | null;
  /** An ad-hoc run's opening request as typed (no repository list); null for a tracker run. */
  request?: string | null;
  /** The Hive facts the agents were given (#108) and the dashboard they link to; null = none saved. */
  hiveBrief?: { facts: HiveBriefFactView[]; dashboardUrl: string | null } | null; }
/** GET /api/runs/:id/review-threads: the open threads on the run's PR/MR, or why it can't address them. */
export interface ReviewThreadsWire { eligible: boolean; reason: string | null; url: string | null; threads: ReviewThread[] }
export interface RunsQuery { state?: string; teamName?: string; deliveryOutcome?: string; search?: string; since?: string; limit?: number; offset?: number }
export interface Identity { user: string; verified: boolean; mode: string }
export interface Fleet extends FleetWire { monthCostUsd: number; monthUnpricedRuns?: number; /** 0 or absent (an older api): no budget. */ monthlyBudgetUsd?: number }
// Mirrors SetupItem/SetupStatus in apps/api/src/routes/setup.ts (the first-run checklist, #83).
/** A configured repository (or GitLab group) a passing check left out, and why (#177). */
export interface SkippedRepo { repo: string; reason: string }
export interface SetupConnection { connection: string; ok: boolean; identity?: string; reason?: string; skipped?: SkippedRepo[] }
export interface SetupItem { id: string; title: string; done: boolean; optional?: boolean; reason?: string; warning?: string; identity?: string; envPinned?: boolean; link: string; problem?: 'credential-rejected' | 'connection-failed'; connections?: SetupConnection[] }
export interface SetupStatus { items: SetupItem[]; complete: boolean }
// Mirrors apps/api/src/routes/skills.ts: the list sends file sizes, not contents.
export type SkillSummary = Omit<ThirdPartySkill, 'files'> & { files: { path: string; size: number }[] };
export interface SkippedFile { path: string; reason: string }
/** What adding a link would store. Nothing is saved yet, so there's no id, enabled or roles. */
export type SkillPreview = Pick<ThirdPartySkill, 'name' | 'description' | 'sourceUrl' | 'sourceRef' | 'commitSha' | 'files'>;

import type { RepoPreview } from './queue-repos';
import { operatorHeaders } from './operator-name';

/** fetch, plus the X-Operator header when this browser has a name set (#129); nothing extra when it hasn't. */
function send(url: string, init: RequestInit = {}): Promise<Response> {
  const op = operatorHeaders();
  if (!Object.keys(op).length) return fetch(url, init);
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(op)) headers.set(k, v);
  return fetch(url, { ...init, headers });
}

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

/** A JSON request whose refusals carry a reason the UI shows as-is. Never throws on a 4xx. */
async function sendJson<T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T & { reason?: string } }> {
  const r = await send(url, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as T & { reason?: string } };
}

// Ticket ids are provider-shaped and can carry both '/' and '#'
// (GitHub: `owner/repo#123`). The `/dispatch/*` splat route keeps slashes as
// path structure, so encode everything EXCEPT '/' when building the URL, then
// decode once on the way out. `#` MUST be encoded or the browser eats it as a
// fragment; React Router does not decode `%23` for us (only `%2F`), so we keep
// the id fully url-encoded apart from the slashes the splat expects.
export const encodeTicketId = (id: string) => encodeURIComponent(id).replace(/%2F/gi, '/');
export const decodeTicketId = (splat: string) => decodeURIComponent(splat);

export const api = {
  me: () => send('/api/me').then(j<Identity>),
  // The connected trackers and code hosts, in connection order (names only).
  connections: () => send('/api/connections').then(j<{ tickets: string[]; scm: string[] }>),
  tickets: (q: { connection?: string[]; scope?: string[]; search?: string; bucket?: string[]; sprint?: string[]; status?: string[]; excludeDone?: boolean; updatedWithinDays?: number; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (q.connection?.length) p.set('connection', q.connection.join(','));
    if (q.scope?.length) p.set('scope', q.scope.join(','));
    if (q.search) p.set('search', q.search);
    if (q.bucket?.length) p.set('bucket', q.bucket.join(','));
    if (q.sprint?.length) p.set('sprint', q.sprint.join(','));
    if (q.status?.length) p.set('status', q.status.join(','));
    if (q.excludeDone) p.set('excludeDone', 'true');
    if (q.updatedWithinDays) p.set('updatedWithinDays', String(q.updatedWithinDays));
    if (q.limit) p.set('limit', String(q.limit));
    const qs = p.toString();
    return send(`/api/tickets${qs ? `?${qs}` : ''}`).then(j<{ tickets: TicketRow[]; sources?: TicketSourceRow[] }>);
  },
  findTickets: (q: string, prefixes: string[]) => send(`/api/tickets/find?q=${encodeURIComponent(q)}&prefixes=${encodeURIComponent(prefixes.join(','))}`).then(j<{ tickets: TicketRow[] }>),
  ticket: (id: string) => send(`/api/tickets/${encodeURIComponent(id)}`).then(j<TicketRow>),
  // Board/sprint/status discovery of one tracker: `connection`, else the default one.
  ticketScopes: (connection?: string) => send(`/api/tickets/scopes${query([['connection', connection]])}`).then(j<TicketScope[]>),
  ticketSprints: (scopeId: string, connection?: string) => send(`/api/tickets/scopes/${encodeURIComponent(scopeId)}/sprints${query([['connection', connection]])}`).then(j<TicketSprint[]>),
  ticketStatuses: (scope?: string, connection?: string) => send(`/api/tickets/statuses${query([['scope', scope], ['connection', connection]])}`).then(j<string[]>),
  dispatchPreview: (id: string) => send(`/api/tickets/${encodeURIComponent(id)}/dispatch`).then(j<{ ticket: { id: string; key: string; title: string }; team: unknown; gates: Record<string, { mode: string }>; repos: { id: string; path: string }[]; suggestedRepoId: string | null; suggestedRepoReason?: string | null; mentionedRepoIds?: string[]; whyNot: string[]; blocker: { code: string; reason: string; link: string } | null; models: { id: string; label: string; tier: string; runtimes: string[] }[]; runtimes: string[]; defaultModels: Record<string, string>; defaultRuntimes: Record<string, string>; efforts: string[]; defaultEfforts: Record<string, string | null>; orgDisabledRoles?: string[] }>),
  adhocLimits: () => send('/api/adhoc/limits').then(j<AdhocLimits>),
  createAdhoc: (body: { title: string; body: string; files: AdhocFileInput[]; chat?: boolean }) =>
    send('/api/adhoc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: (await r.json().catch(() => ({}))) as { task?: AdhocTask; reason?: string } })),
  listAdhoc: () => send('/api/adhoc').then(j<{ tasks: AdhocTask[] }>),
  deleteAdhoc: (id: string) => send(`/api/adhoc/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(async (r) => ({ status: r.status })),
  listRecurring: () => send('/api/recurring').then(j<{ tasks: RecurringTask[] }>),
  createRecurring: (body: CreateRecurringTaskInput) =>
    send('/api/recurring', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: (await r.json().catch(() => ({}))) as { task?: RecurringTask; reason?: string } })),
  updateRecurring: (id: string, patch: UpdateRecurringTaskInput) =>
    send(`/api/recurring/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
      .then(async (r) => ({ status: r.status, body: (await r.json().catch(() => ({}))) as { task?: RecurringTask; reason?: string } })),
  setRecurringPaused: (id: string, paused: boolean) =>
    send(`/api/recurring/${encodeURIComponent(id)}/${paused ? 'pause' : 'resume'}`, { method: 'POST' }).then(j<{ task: RecurringTask }>),
  deleteRecurring: (id: string) => send(`/api/recurring/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(async (r) => ({ status: r.status })),
  theme: () => send('/api/theme').then(j<ActiveThemeWire>),
  themes: () => send('/api/themes').then(j<{ themes: ThemeSummaryWire[]; slots: string[]; maxMb: number; envPinned: boolean }>),
  setTheme: (id: string) => sendJson<ActiveThemeWire>('PUT', '/api/theme', { id }),
  addTheme: (zipBase64: string) => sendJson<{ theme?: { manifest: { id: string; name: string } }; pictures?: string[] }>('POST', '/api/themes', { zipBase64 }),
  deleteTheme: (id: string) => sendJson<{ ok?: true }>('DELETE', `/api/themes/${encodeURIComponent(id)}`),
  uploadThemePictures: (id: string, zipBase64: string) =>
    sendJson<{ images?: Record<string, ThemeImageRef>; replaced?: string[] }>('POST', `/api/themes/${encodeURIComponent(id)}/images`, { zipBase64 }),
  /** Without a state: every picture the member has. With one: just that picture. */
  deleteThemePicture: (id: string, slot: string, state?: string) =>
    sendJson<{ ok?: true; deleted?: number }>('DELETE', `/api/themes/${encodeURIComponent(id)}/images/${encodeURIComponent(slot)}${state ? `/${encodeURIComponent(state)}` : ''}`),
  startReadiness: () => send('/api/start-readiness').then(j<{ ok: true; repos: { id: string; path: string }[] } | { ok: false; code: string; reason: string; link: string }>),
  dispatch: (id: string, body: { repoId?: string; reviewOf?: string; maxCostUsd?: number; by?: string; gateOverrides?: Record<string, { mode: string }>; modelOverrides?: Record<string, string>; effortOverrides?: Record<string, string>; runtimeOverrides?: Record<string, string>; skipRoles?: string[] }) =>
    send(`/api/tickets/${encodeURIComponent(id)}/dispatch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() })),
  runs: (q: RunsQuery = {}) => {
    const p = new URLSearchParams();
    if (q.state) p.set('state', q.state);
    if (q.teamName) p.set('teamName', q.teamName);
    if (q.deliveryOutcome) p.set('deliveryOutcome', q.deliveryOutcome);
    if (q.search) p.set('search', q.search);
    if (q.since) p.set('since', q.since);
    p.set('limit', String(q.limit ?? 25));
    p.set('offset', String(q.offset ?? 0));
    return send(`/api/runs?${p.toString()}`).then(j<{ runs: Run[]; total: number }>);
  },
  run: (id: string) => send(`/api/runs/${encodeURIComponent(id)}`).then(j<RunDetail>),
  runReport: (id: string) => send(`/api/runs/${encodeURIComponent(id)}/report`).then(j<{ markdown: string }>),
  cancel: (id: string, by?: string | null) => send(`/api/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(by ? { by } : {}) }).then(j),
  resume: (id: string) => send(`/api/runs/${encodeURIComponent(id)}/resume`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(j),
  resolveConflict: (id: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/resolve-conflict`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).reason ?? `resolve failed: ${r.status}`); }),
  retry: (id: string, note?: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/retry`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { ok?: boolean; reason?: string } })),
  moveRun: (id: string, repoId: string, note?: string) =>
    sendJson<{ ok?: boolean }>('POST', `/api/runs/${encodeURIComponent(id)}/move`, { repoId, note: note?.trim() || undefined }),
  postReview: (id: string, by: string) =>
    sendJson<{ ok?: boolean; anchored?: number; fallback?: number }>('POST', `/api/runs/${encodeURIComponent(id)}/review/post`, { by }),
  answer: (id: string, reply: string, by: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/answer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reply, by }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { ok?: boolean; reason?: string } })),
  chat: (id: string, message: string, by: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, by }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { ok?: boolean; reason?: string } })),
  requestChanges: (id: string, message: string, by: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/request-changes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, by }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { ok?: boolean; reason?: string } })),
  reviewThreads: (id: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/review-threads`).then((r) => j<ReviewThreadsWire>(r)),
  addressReviewComments: (id: string, threadIds: string[], note: string | undefined, by: string) =>
    sendJson<{ ok?: boolean; sentIds?: string[]; notSentIds?: string[] }>('POST', `/api/runs/${encodeURIComponent(id)}/address-review-comments`, { threadIds, note, by }),
  skipRole: (id: string, by: string) =>
    send(`/api/runs/${encodeURIComponent(id)}/skip`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ by }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { ok?: boolean; reason?: string } })),
  resolveGate: (gateId: string, decision: 'approve' | 'reject', by: string, note?: string, editedArtifact?: string) =>
    send(`/api/gates/${encodeURIComponent(gateId)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision, by, note, editedArtifact }) }).then(j),
  settings: () => send('/api/settings').then(j<{ settings: SettingView[] }>),
  putSetting: (key: string, value: unknown) =>
    send(`/api/settings/${encodeURIComponent(key)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { settings?: SettingView[]; reason?: string } })),
  deleteSetting: (key: string) => send(`/api/settings/${encodeURIComponent(key)}`, { method: 'DELETE' }).then(j<{ settings: SettingView[] }>),
  ticketPreflight: (connection?: string) => send(`/api/providers/ticket/preflight${connection ? `?connection=${encodeURIComponent(connection)}` : ''}`).then(j<{ connection?: string; kind?: string; ok: boolean; identity?: string; reason?: string; skipped?: SkippedRepo[] }>),
  scmPreflight: (connection?: string) => send(`/api/providers/scm/preflight${connection ? `?connection=${encodeURIComponent(connection)}` : ''}`).then(j<{ connection?: string; kind?: string; ok: boolean; identity?: string; reason?: string; skipped?: SkippedRepo[] }>),
  models: () => send('/api/models').then(j<{ models: { id: string; label: string; tier: string; providerId: string; runtimes: string[] }[] }>),
  vertexCheckStart: (req: { projectId: string; region: string; models: string[] }) => sendJson<{ id: string }>('POST', '/api/providers/vertex/check', req),
  vertexCheck: (id: string) => send(`/api/providers/vertex/check/${encodeURIComponent(id)}`).then(j<VertexCheckState>),
  ollamaModels: (source: OllamaSource) => send(`/api/providers/ollama/models?source=${source}`).then(j<OllamaModelsResult>),
  ollamaCheck: (source: OllamaSource, model: string) => sendJson<OllamaCheck>('POST', '/api/providers/ollama/check', { source, model }),
  ollamaCatalogue: (models: { id: string; tier?: string }[]) => sendJson<{ ok?: boolean; models?: string[]; reason?: string }>('POST', '/api/providers/ollama/catalogue', { models }),
  openaiCheck: () => send('/api/providers/openai/check').then(j<{ ok: boolean; identity?: string; reason?: string; code?: string }>),
  fleet: () => send('/api/fleet').then(j<Fleet>),
  setupStatus: () => send('/api/setup/status').then(j<SetupStatus>),
  localWorker: () => send('/api/workers/local').then(j<LocalWorkerStatus>),
  startLocalWorker: () => send('/api/workers/local/start', { method: 'POST' }).then(j<LocalWorkerStatus>),
  today: () => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    return send(`/api/today?since=${encodeURIComponent(d.toISOString())}`).then(j<TodayWire>);
  },
  queue: () => send('/api/queue').then(j<{ entries: WorkQueueEntry[] }>),
  // Where each ticket would start if queued now (repoId null: a person has to choose).
  repoPreview: (ids: string[]) =>
    send('/api/tickets/repo-preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) })
      .then(j<{ repos: { id: string; path: string }[]; previews: RepoPreview[] }>),
  enqueue: (items: { ticketId: string; ticketKey: string; ticketProvider: string; repoId?: string | null; maxCostUsd?: number | null }[], mode: 'serial' | 'parallel') =>
    send('/api/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items, mode }) })
      .then(async (r) => ({ status: r.status, body: await r.json() as { added?: number; skipped?: number; reason?: string } })),
  reorderQueue: (id: string, beforeId: string | null) =>
    send(`/api/queue/${encodeURIComponent(id)}/reorder`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ beforeId }) }).then(j),
  removeQueueEntry: (id: string) => send(`/api/queue/${encodeURIComponent(id)}`, { method: 'DELETE' }).then(j),
  // A refused entry: back on Up next (requeued false: the ticket was already there, so it was only dismissed).
  retryQueueEntry: (id: string) => send(`/api/queue/${encodeURIComponent(id)}/retry`, { method: 'POST' }).then(j<{ ok: true; requeued: boolean }>),
  notifications: (unreadOnly = false) => send(`/api/notifications${unreadOnly ? '?unreadOnly=true' : ''}`).then(j<{ notifications: NotificationWire[]; unread: number }>),
  markNotificationsRead: (id: string | null) => send('/api/notifications/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) }).then(j),
  clearNotifications: () => send('/api/notifications/clear', { method: 'POST' }).then(j),
  updates: () => send('/api/updates').then(j<UpdateStatus>),
  checkUpdates: () => send('/api/updates/check', { method: 'POST' }).then(j<UpdateStatus>),
  /** 409 = refused, 502 = the supervisor failed; both carry a `reason` to show as-is. */
  applyUpdate: () => sendJson<{ started?: boolean; version?: string }>('POST', '/api/updates/apply'),
  skills: () => send('/api/skills').then(j<{ skills: SkillSummary[] }>),
  previewSkill: (url: string) => sendJson<{ skill?: SkillPreview; skipped?: SkippedFile[] }>('POST', '/api/skills/preview', { url }),
  addSkill: (url: string, id?: string) => sendJson<{ skill?: SkillSummary; skipped?: SkippedFile[] }>('POST', '/api/skills', id ? { url, id } : { url }),
  setSkillState: (id: string, state: { enabled?: boolean; roles?: SkillRole[] }) =>
    sendJson<{ skill?: SkillSummary }>('PATCH', `/api/skills/${encodeURIComponent(id)}`, state),
  refreshSkill: (id: string) => sendJson<{ skill?: SkillSummary; skipped?: SkippedFile[] }>('POST', `/api/skills/${encodeURIComponent(id)}/refresh`),
  deleteSkill: (id: string) => sendJson<{ ok?: true }>('DELETE', `/api/skills/${encodeURIComponent(id)}`),
  health: () => send('/health').then(j<{ ok: boolean }>),
  /** One task's tool events (ascending seq): the latest page, or before/after a seq. */
  taskActivity: (runId: string, taskId: string, q: { before?: number; after?: number; limit?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
    return send(`/api/runs/${encodeURIComponent(runId)}/tasks/${encodeURIComponent(taskId)}/activity${qs ? `?${qs}` : ''}`)
      .then(j<{ events: RunEvent[]; hasEarlier: boolean }>);
  },
};

/** A queue entry the scheduler just started or refused (a `queue:changed` frame). */
export interface QueueChange { id: string; state: string }

/** A notification row that just committed (a `notification` frame). */
export interface NotificationWritten { id: string; kind: string }

interface Subscriber {
  onEvent: (e: RunEvent) => void;
  onOpen?: () => void;
  onQueue?: (c: QueueChange) => void;
  onNotification?: (n: NotificationWritten) => void;
}

// One stream per tab, shared by every subscriber (browsers allow only ~6 connections
// per origin, and each open tab used to hold one per bell, panel and page). A hidden
// tab, or one being left, holds none: showing it again reopens the stream and fires
// every `onOpen`, so pages re-read what they missed.
const hub = {
  subs: new Set<Subscriber>(),
  es: null as EventSource | null,
  open: false,
  leaving: false,
  watching: false,
};

function hubDeliver<T>(data: string, pick: (s: Subscriber) => ((v: T) => void) | undefined): void {
  let v: T;
  try { v = JSON.parse(data); } catch { return; }
  for (const s of [...hub.subs]) {
    const fn = pick(s);
    if (fn) try { fn(v); } catch { /* one subscriber's error doesn't stop the rest */ }
  }
}

function hubOpened(): void {
  for (const s of [...hub.subs]) if (s.onOpen) try { s.onOpen(); } catch { /* ignore */ }
}

function hubClose(): void {
  hub.es?.close();
  hub.es = null;
  hub.open = false;
}

function hubSync(): void {
  const hidden = typeof document !== 'undefined' && document.hidden;
  const want = hub.subs.size > 0 && !hidden && !hub.leaving;
  if (!want) { hubClose(); return; }
  if (hub.es) return;
  const es = new EventSource('/api/events');
  hub.es = es;
  es.onopen = () => { if (hub.es !== es) return; hub.open = true; hubOpened(); };
  es.onerror = () => { if (hub.es === es) hub.open = false; };
  es.addEventListener('run:event', (ev) => { if (hub.es === es) hubDeliver<RunEvent>((ev as MessageEvent).data, (s) => s.onEvent); });
  es.addEventListener('queue:changed', (ev) => { if (hub.es === es) hubDeliver<QueueChange>((ev as MessageEvent).data, (s) => s.onQueue); });
  es.addEventListener('notification', (ev) => { if (hub.es === es) hubDeliver<NotificationWritten>((ev as MessageEvent).data, (s) => s.onNotification); });
}

function hubWatch(): void {
  if (hub.watching) return;
  hub.watching = true;
  if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', hubSync);
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pagehide', hubPageHide);
    window.addEventListener('pageshow', hubPageShow);
  }
}

function hubPageHide(): void { hub.leaving = true; hubSync(); }
function hubPageShow(): void { hub.leaving = false; hubSync(); }

/** Tests only: drop every subscriber and the stream, and forget the page listeners. */
export function resetEventHub(): void {
  hub.subs.clear();
  hubClose();
  hub.leaving = false;
  hub.watching = false;
}

/**
 * Subscribe to the run event stream. Calls back on every run:event frame, and
 * `onOpen` each time the stream opens — again after a reconnect or when a hidden
 * tab is shown, so a caller can fetch what it missed. `onQueue` gets each
 * queue:changed frame and `onNotification` each notification frame. Every caller
 * in a tab shares one connection.
 */
export function subscribeEvents(onEvent: (e: RunEvent) => void, onOpen?: () => void, opts: { onQueue?: (c: QueueChange) => void; onNotification?: (n: NotificationWritten) => void } = {}): () => void {
  const sub: Subscriber = { onEvent, onOpen, onQueue: opts.onQueue, onNotification: opts.onNotification };
  hub.subs.add(sub);
  hubWatch();
  hubSync();
  if (hub.open && onOpen) {
    const es = hub.es;
    queueMicrotask(() => { if (hub.subs.has(sub) && hub.es === es) try { onOpen(); } catch { /* ignore */ } });
  }
  return () => { if (hub.subs.delete(sub)) hubSync(); };
}

/**
 * A run page's live feed: each pushed event for `runId` goes to onEvent and the run is
 * re-read into onDetail, so the page follows the run with no reload. Each (re)open
 * re-reads it too, so a tab shown again catches up.
 */
export function followRun(runId: string, onEvent: (e: RunEvent) => void, onDetail: (d: RunDetail) => void, onOpen?: () => void): () => void {
  const reread = () => { api.run(runId).then(onDetail).catch(() => {}); };
  return subscribeEvents((e) => {
    if (e.runId !== runId) return;
    onEvent(e);
    reread();
  }, () => { reread(); onOpen?.(); });
}
