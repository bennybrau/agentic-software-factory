import { useQuery } from '@tanstack/react-query';
import { connectionLabel } from '@asf/shared/ui';
import { api, type SetupItem } from '../../api';

export interface SkippedLine { key: string; repo: string; host: string; reason: string }

/**
 * The repositories a working connection left out (#177), one line per
 * (provider, repository): a repository skipped both as a ticket source and as a
 * code host (one GitHub repo, one token) is said once.
 */
export function skippedLines(items: SetupItem[]): SkippedLine[] {
  const seen = new Map<string, SkippedLine>();
  for (const item of items) {
    for (const c of item.connections ?? []) {
      for (const s of c.skipped ?? []) {
        const key = `${c.connection}|${s.repo}`;
        if (!seen.has(key)) seen.set(key, { key, repo: s.repo, host: connectionLabel(c.connection), reason: s.reason });
      }
    }
  }
  return [...seen.values()];
}

/**
 * Shown on Settings under the setup notice while a configured repository can't be
 * used. The connection still works with the others; this says which were left out
 * and why, so a deleted or renamed repository doesn't go unnoticed.
 */
export function SkippedRepos() {
  const { data } = useQuery({ queryKey: ['setup-status'], queryFn: api.setupStatus, staleTime: 30_000 });
  const lines = data ? skippedLines(data.items) : [];
  if (lines.length === 0) return null;
  return (
    <div className="notice" role="status">
      <span>
        <b>Some repositories were left out</b>
        {lines.map((l) => <span key={l.key} className="muted small">⚠ {l.repo} ({l.host}): {l.reason}</span>)}
      </span>
    </div>
  );
}
