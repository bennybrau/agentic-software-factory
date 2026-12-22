import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = dirname(fileURLToPath(import.meta.url));
// Every `import … from`, `export … from` and side-effect `import '…'` specifier, type-only included.
const SPECIFIER = /(?:^|[\s;])(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;

test('@asf/shared/ui reaches no node built-in through its relative imports', () => {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = readFileSync(file, 'utf8');
    for (const [, spec] of code.matchAll(SPECIFIER)) {
      if (spec.startsWith('.')) visit(join(dirname(file), spec.replace(/\.js$/, '.ts')));
      else if (isBuiltin(spec)) offenders.push(`${relative(src, file)} imports ${spec}`);
    }
  };
  visit(join(src, 'ui.ts'));
  assert.ok(seen.has(join(src, 'run.ts')), 'walk did not reach run.ts');
  assert.deepEqual(offenders, []);
});
