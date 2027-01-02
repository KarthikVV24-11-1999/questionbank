import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { run, skippedIn, start, stopEverything } from './run.mjs';

const dir = mkdtempSync(join(tmpdir(), 'qb-verify-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const testFile = (name, body) => {
  const path = join(dir, `${name}.test.mjs`);
  writeFileSync(path, `import { it } from 'node:test';\n${body}\n`);
  return path;
};
const node = (args) => run(process.execPath, args, { cwd: dir, echo: false });

describe('a step of pnpm verify', () => {
  it('fails on a run that passes with a test skipped or left to do', async () => {
    await node(['--test', testFile('ran', "it('runs', () => {});")]);
    await assert.rejects(node(['--test', testFile('skipped', "it.skip('waits', () => {});")]), /skipped tests[\s\S]*skipped 1/u);
    await assert.rejects(node(['--test', testFile('todo', "it.todo('later');")]), /todo 1/u);
    await assert.rejects(node(['--test', '--test-reporter=spec', testFile('spec', "it.skip('waits', () => {});")]), /skipped 1/u);
  });

  it('reads the summary lines of vitest, with or without pnpm\'s prefix and colour, and nothing else', () => {
    assert.equal(skippedIn(' Test Files  3 passed | 1 skipped (4)').length, 1);
    assert.equal(skippedIn('apps/api test:       Tests  1 failed | 30 passed | 2 skipped (33)').length, 1);
    assert.equal(skippedIn('\u001b[2m      Tests \u001b[22m \u001b[32m3 passed\u001b[39m | \u001b[33m1 todo\u001b[39m (4)').length, 1);
    assert.deepEqual(skippedIn(' Test Files  4 passed (4)\n      Tests  40 passed (40)\n# skipped 0\n✓ Tests 2 skipped rows'.split('✓')[0]), []);
    assert.deepEqual(skippedIn('  ✓ counts the questions a learner skipped (2 ms)'), []);
  });

  it('fails on a step that exits with anything but 0', async () => {
    await assert.rejects(node(['-e', 'process.exit(3)']), /exited 3/u);
  });

  it('stops what it started, and what that started', async () => {
    const parent = start(process.execPath, ['-e', "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']); console.log(c.pid); setInterval(() => {}, 1000)"], { cwd: dir, env: process.env });
    while (!parent.log().includes('\n')) await new Promise((resolve) => setTimeout(resolve, 20));
    const grandchild = Number(parent.log());
    await stopEverything();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        process.kill(grandchild, 0);
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('the grandchild is still running');
  });
});
