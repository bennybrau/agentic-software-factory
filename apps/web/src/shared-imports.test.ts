import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

// The lint rule in eslint.config.mjs that keeps node-only code out of the browser bundle.
const cwd = fileURLToPath(new URL('../../../', import.meta.url));
const filePath = fileURLToPath(new URL('./shared-imports-probe.ts', import.meta.url));
const eslint = new ESLint({ cwd });

async function restricted(code: string): Promise<string[]> {
  const [result] = await eslint.lintText(`${code}\nexport { };\n`, { filePath });
  return result.messages.filter((m) => m.ruleId === '@typescript-eslint/no-restricted-imports').map((m) => m.message);
}

test('a runtime import from the @asf/shared barrel is an error', async () => {
  const messages = await restricted("import { isTerminal, type Run } from '@asf/shared';\nexport const f = (r: Run) => isTerminal(r.state);");
  assert.equal(messages.length, 1);
  assert.match(messages[0], /@asf\/shared\/ui/);
});

test('type-only imports from @asf/shared and runtime imports from @asf/shared/ui are allowed', async () => {
  assert.deepEqual(await restricted("import type { Run } from '@asf/shared';\nexport type R = Run;"), []);
  assert.deepEqual(await restricted("import { type Run } from '@asf/shared';\nexport type R = Run;"), []);
  assert.deepEqual(await restricted("import { isTerminal } from '@asf/shared/ui';\nexport const f = isTerminal;"), []);
});
