import { connectionLabel, parseRef, sameRef, ticketReposMentioned, type RepoMention } from '@asf/shared';
import type { Repo, ScmProvider, SkippedRepo, Ticket, TicketProvider } from '@asf/shared';
import { qualifySkipped, type ScmHostState, type ScmSetReadiness } from './providers/scm/set.js';

/**
 * Can work start at all, and in which repository?
 *
 * A run with no repository has nowhere to put code: the planner reads an empty
 * directory and asks "where is the repo?", and a writing role fails outright
 * (segment.ts). So a ticket source on its own is not enough. Nothing may start
 * (hand dispatch, the queue, the scheduler) until source control is connected
 * and at least one repository is reachable, and each run is bound to exactly
 * one repository at dispatch. Refuse with a plain reason and a link to the
 * panel that fixes it, rather than create a run that can't do anything.
 */

/** Where the operator fixes a missing repository. */
export const CODE_SETTINGS_LINK = '/settings#code';

export type RepoBlocker = 'scm_not_connected' | 'no_repos' | 'repo_not_found' | 'repo_ambiguous';

export type Readiness =
  | { ok: true; repos: Repo[]; hosts: ScmHostState[]; skipped: SkippedRepo[] }
  | { ok: false; code: RepoBlocker; reason: string; link: string; hosts: ScmHostState[] };

/** A sentence: capitalised, ending in a full stop. */
const sentence = (s: string) => s.replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?])$/, '$1.');

/** One plain provider as a single code host. */
async function singleHost(scm: ScmProvider): Promise<ScmSetReadiness> {
  const pf = await scm.preflight().catch((e: Error) => ({ ok: false as const, reason: e.message }));
  if (!pf.ok) return { hosts: [{ connection: scm.kind, ok: false, reason: pf.reason }], repos: [], skipped: [] };
  return {
    hosts: [{ connection: scm.kind, ok: true }],
    repos: await scm.searchRepos('').catch(() => [] as Repo[]),
    skipped: qualifySkipped(scm.kind, pf.skipped),
  };
}

/**
 * Source control is connected and names at least one reachable repository. With
 * several code hosts (the ScmSet's `live`, which carries `readiness()`), a host
 * that is down drops out with its reason and the rest still work; only no ready
 * host, or no repository on any ready host, blocks.
 */
export async function startReadiness(scm: ScmProvider & { readiness?: () => Promise<ScmSetReadiness> }): Promise<Readiness> {
  const { hosts, repos, skipped } = scm.readiness ? await scm.readiness() : await singleHost(scm);
  if (!hosts.some((h) => h.ok)) {
    const why = hosts.length === 1
      ? sentence(hosts[0].reason ?? 'The connection check failed.')
      : hosts.map((h) => `${h.connection}: ${sentence(h.reason ?? 'The connection check failed.')}`).join(' ');
    return { ok: false, code: 'scm_not_connected', link: CODE_SETTINGS_LINK, hosts,
      reason: `Connect the repository the work goes into before starting anything. ${why}` };
  }
  if (repos.length === 0) {
    return { ok: false, code: 'no_repos', link: CODE_SETTINGS_LINK, hosts,
      reason: 'Source control is connected but no repository is chosen. Add the repository the work goes into (Settings → Where does your code live?) before starting anything.' };
  }
  return { ok: true, repos, hosts, skipped };
}

/**
 * The repository a ticket's own text settles, when it settles one: exactly one connected
 * repository named anywhere, or exactly one named in the title (the title says what the
 * ticket is about; the description may only mention neighbours). Several named with no
 * single one in the title is a guess, so null, and the caller asks a person.
 */
export function repoFromMentions(mentioned: RepoMention[]): RepoMention | null {
  if (mentioned.length === 1) return mentioned[0];
  const inTitle = mentioned.filter((m) => m.where === 'title');
  return inTitle.length === 1 ? inTitle[0] : null;
}

/**
 * A repository in words, naming its code host when there are several
 * (`acme/web on GitLab`), so a reason doesn't leave a person guessing which acme/web.
 */
export function repoOnHost(repo: { id: string; path: string; connection?: string }, hostCount: number): string {
  if (hostCount <= 1) return repo.path;
  const host = repo.connection ?? parseRef(repo.id, '').connection;
  return host ? `${repo.path} on ${connectionLabel(host)}` : repo.path;
}

/** Why the ticket's text picked `m`, in words a person reads. */
export function mentionReason(m: RepoMention, hostCount = 1): string {
  return `The ticket ${m.where === 'title' ? 'title' : 'description'} mentions ${repoOnHost({ id: m.id, path: m.name }, hostCount)}.`;
}

/** The refusal when several repositories are connected and nothing settles one. */
function ambiguous(ticket: Ticket, repos: Repo[], mentioned: RepoMention[]) {
  const named = mentioned.length
    ? ` It mentions ${mentioned.map((m) => m.path).join(', ')}, so pick one of those or another.`
    : '';
  return { ok: false as const, code: 'repo_ambiguous' as const, link: CODE_SETTINGS_LINK,
    reason: `Choose which repository ${ticket.key} should change (${repos.map((r) => r.path).join(', ')}).${named}` };
}

/**
 * The skipped repository `idOrPath` names, if any: the same ref, or a bare path matching
 * a skipped repository's path on any host. A skipped GitLab group is never a repository.
 */
export function skippedAs(skipped: SkippedRepo[], idOrPath: string, scmKind: string): SkippedRepo | undefined {
  return skipped.find((s) => !s.group
    && (sameRef(s.repo, idOrPath, scmKind) || (!parseRef(idOrPath, scmKind).qualified && parseRef(s.repo, scmKind).native === idOrPath)));
}

/** The refusal for a repository the start check left out. */
export function leftOut(ticket: Ticket, s: SkippedRepo) {
  return { ok: false as const, code: 'repo_not_found' as const, link: CODE_SETTINGS_LINK,
    reason: `${sentence(s.reason)} It was left out when source control was checked, so ${ticket.key} can’t start there.` };
}

/**
 * What the ticket's text says about where it goes, counting the repositories the start
 * check left out as well as the connected ones: a ticket about a skipped `acme/web` must
 * not land in the only working repository because its own repository is missing from the
 * list. `settled` is the connected repository the text settles, `leftOut` the skipped one
 * it settles on (at most one of the two); `skippedMentioned` is whether any skipped
 * repository is named at all; `mentioned` lists the connected repositories named only.
 */
export function mentionsWithSkipped(ticket: Ticket, repos: Repo[], skipped: SkippedRepo[], scmKind = ''): {
  settled: RepoMention | null; leftOut: SkippedRepo | null; skippedMentioned: boolean; mentioned: RepoMention[];
} {
  const gone = skipped.filter((s) => !s.group);
  const all = ticketReposMentioned(ticket, [...repos, ...gone.map((s) => ({ id: s.repo, path: parseRef(s.repo, scmKind).native }))]);
  const isGone = (m: RepoMention) => gone.find((s) => s.repo === m.id) ?? null;
  const settled = repoFromMentions(all);
  return {
    settled: settled && !isGone(settled) ? settled : null,
    leftOut: settled && isGone(settled),
    skippedMentioned: all.some((m) => isGone(m)),
    mentioned: all.filter((m) => !isGone(m)),
  };
}

/**
 * The one repository a run works in: the one asked for, else the ticket's own
 * (a GitHub issue lives in a repo), else the one the ticket's text settles
 * (repoFromMentions), else the only one there is. With several and no way to
 * tell, refuse instead of guessing which codebase to change; the reason names
 * the repositories the ticket mentions, when it mentions any. A repository the
 * start check left out (`skipped`) is refused with its reason, never fetched
 * again: getRepo would accept one the token can read but not push to. Text that
 * settles on a skipped repository refuses the same way, and text that names one
 * without settling anything is never sent to the only repository there is.
 */
export async function pickRepo(
  deps: { tickets: TicketProvider; scm: ScmProvider }, ticket: Ticket, repos: Repo[], requested?: string | null, skipped: SkippedRepo[] = [],
): Promise<{ ok: true; repo: Repo } | { ok: false; code: RepoBlocker; reason: string; link: string }> {
  // A qualified ref names its host. A bare value is a path first (the same path on two
  // hosts is ambiguous), then an id on the default connection, then whatever getRepo finds.
  const find = async (idOrPath: string): Promise<Repo | 'ambiguous' | null> => {
    const def = deps.scm.kind;
    if (!parseRef(idOrPath, def).qualified) {
      const byPath = repos.filter((r) => r.path === idOrPath);
      if (byPath.length > 1) return 'ambiguous';
      if (byPath.length === 1) return byPath[0];
    }
    return repos.find((r) => sameRef(r.id, idOrPath, def)) ?? await deps.scm.getRepo(idOrPath).catch(() => null);
  };
  const onSeveralHosts = (path: string) => ({ ok: false as const, code: 'repo_ambiguous' as const, link: CODE_SETTINGS_LINK,
    reason: `More than one code host has a repository at ${path} (${repos.filter((r) => r.path === path).map((r) => r.id).join(', ')}). Choose which one ${ticket.key} should change.` });

  if (requested) {
    const gone = skippedAs(skipped, requested, deps.scm.kind);
    if (gone) return leftOut(ticket, gone);
    const repo = await find(requested);
    if (repo === 'ambiguous') return onSeveralHosts(requested);
    return repo ? { ok: true, repo }
      : { ok: false, code: 'repo_not_found', link: CODE_SETTINGS_LINK, reason: `The repository "${requested}" isn't one source control can reach. Pick one of: ${repos.map((r) => r.path).join(', ')}.` };
  }
  const suggested = deps.tickets.suggestedRepo?.(ticket) ?? null;
  if (suggested) {
    const gone = skippedAs(skipped, suggested, deps.scm.kind);
    if (gone) return leftOut(ticket, gone);
    const repo = await find(suggested);
    if (repo === 'ambiguous') return onSeveralHosts(suggested);
    if (repo) return { ok: true, repo };
  }
  const m = mentionsWithSkipped(ticket, repos, skipped, deps.scm.kind);
  if (m.leftOut) return leftOut(ticket, m.leftOut);
  const named = m.settled && repos.find((r) => r.id === m.settled!.id);
  if (named) return { ok: true, repo: named };
  if (repos.length === 1 && !m.skippedMentioned) return { ok: true, repo: repos[0] };
  return ambiguous(ticket, repos, m.mentioned);
}

export type RepoPreview = { ticketId: string; repoId: string | null; reason: string; mentionedRepoIds: string[] };

/**
 * Where a queued ticket would start, for the Planned tasks confirm panel: the same
 * order as pickRepo with nothing requested, against the connected repositories only
 * (no per-ticket SCM lookup). repoId is null when a person has to choose. A bare
 * suggested id belongs to `scmKind`, the default code connection. With several code
 * hosts (`hostCount`) a reason names the repository's host. A repository the start
 * check left out (`skipped`) is never offered: as in pickRepo, the ticket waits for a person.
 */
export function previewRepo(tickets: TicketProvider, ticket: Ticket, repos: Repo[], scmKind = '', hostCount = 1, skipped: SkippedRepo[] = []): RepoPreview {
  const m = mentionsWithSkipped(ticket, repos, skipped, scmKind);
  const base = { ticketId: ticket.id, mentionedRepoIds: m.mentioned.map((x) => x.id) };
  const suggested = tickets.suggestedRepo?.(ticket) ?? null;
  const gone = suggested ? skippedAs(skipped, suggested, scmKind) : undefined;
  if (gone) return { ...base, repoId: null, reason: leftOut(ticket, gone).reason };
  const own = suggested ? repos.find((r) => sameRef(r.id, suggested, scmKind) || r.path === suggested) : undefined;
  if (own) return { ...base, repoId: own.id, reason: `This ticket belongs to ${repoOnHost(own, hostCount)}.` };
  if (m.leftOut) return { ...base, repoId: null, reason: leftOut(ticket, m.leftOut).reason };
  if (m.settled) return { ...base, repoId: m.settled.id, reason: mentionReason(m.settled, hostCount) };
  if (repos.length === 1 && !m.skippedMentioned) return { ...base, repoId: repos[0].id, reason: `${repoOnHost(repos[0], hostCount)} is the only repository connected.` };
  return { ...base, repoId: null, reason: ambiguous(ticket, repos, m.mentioned).reason };
}
