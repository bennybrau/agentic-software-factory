import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const read = (p: string) => readFileSync(root(p), 'utf8');

test('Dockerfiles use Node 26 base images', () => {
  for (const app of ['api', 'registry', 'worker']) {
    const images = [...read(`apps/${app}/Dockerfile`).matchAll(/^FROM (node:\S+)/gm)].map((m) => m[1]);
    assert.ok(images.length >= 2, `${app}: expected build + runtime stages`);
    for (const img of images) assert.match(img, /^node:26-/, `${app}: ${img}`);
  }
});

test('Dockerfiles install a pinned corepack (not bundled on Node >= 25)', () => {
  for (const app of ['api', 'registry', 'worker']) {
    const df = read(`apps/${app}/Dockerfile`);
    assert.match(df, /corepack@\d+\.\d+\.\d+/, `${app}: no pinned corepack`);
    assert.ok(df.indexOf('corepack@') < df.indexOf('corepack enable'), `${app}: install before enable`);
  }
});

test('CI workflows run Node 26', () => {
  assert.match(read('.github/workflows/ci.yml'), /node-version: 26\b/);
  const e2e = read('.github/workflows/install-e2e.yml');
  assert.match(e2e, /node-version: 26\b/);
  assert.match(e2e, /node:26-slim/);
  assert.doesNotMatch(e2e, /node:22/);
});

test('package.json engines and @types/node track Node 26', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.engines.node, '>=26');
  const types = pkg.devDependencies?.['@types/node'];
  if (types) assert.match(types, /26/);
});

test('setup.sh requires Node 26+', () => {
  const sh = read('scripts/setup.sh');
  assert.match(sh, /-ge 26/);
  assert.doesNotMatch(sh, /-ge 22/);
});
