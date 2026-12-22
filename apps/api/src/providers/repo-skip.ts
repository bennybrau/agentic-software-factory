import type { SkippedRepo } from '@asf/shared';
import { httpStatusOf } from './rejected.js';

/**
 * One configured repository that can't be read must not take the rest down
 * (#177). This is the one rule every provider uses to tell "this repository is
 * gone or closed to us" (skip it, keep the others) from "the connection is
 * broken" (fail as before): a dead token (401), a rate limit (429, or a 403
 * that says so), a server error or a network error says nothing about one
 * repository, so it never skips.
 *
 * Returns the reason to show for a skipped repository (or group), or null when
 * the caller should fail. `gh()`/`gl()` mark a rate-limited answer with
 * "(rate limited)" in the error; a body that says "rate limit" counts too.
 */
export function repoSkipReason(service: string, repo: string, err: unknown): string | null {
  const status = httpStatusOf(err);
  if (status === 404) return `${service} can’t find ${repo}. It was renamed, deleted or made private, or the token can’t see it.`;
  if (status === 410) return `${repo} is gone from ${service} (410).`;
  if (status === 451) return `${service} blocks ${repo} for legal reasons (451).`;
  if (status === 403 && !/rate limit/i.test((err as Error)?.message ?? '')) return `${service} refuses the token access to ${repo} (403).`;
  return null;
}

/** "(rate limited) " when a failed answer says the token is out of requests; else "". */
export function rateLimitNote(res: Response): string {
  const h = res.headers;
  return h?.get('x-ratelimit-remaining') === '0' || h?.has('retry-after') ? '(rate limited) ' : '';
}

/** The failed preflight when every configured repository was skipped: each one named, with its reason. */
export function allSkipped(skipped: SkippedRepo[]): { ok: false; reason: string } {
  return { ok: false, reason: skipped.map((s) => s.reason).join(' ') };
}
