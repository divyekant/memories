import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureEnvVar } from '../cli/lib/env-file.mjs';

test('ensureEnvVar creates file, appends, skips existing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mem-env-'));
  const f = join(dir, 'cfg/env');
  assert.deepEqual(await ensureEnvVar(f, 'MEMORIES_URL', 'http://localhost:8900'), { added: true });
  assert.deepEqual(await ensureEnvVar(f, 'MEMORIES_URL', 'http://other'), { added: false });
  const body = await readFile(f, 'utf8');
  assert.equal(body, "MEMORIES_URL='http://localhost:8900'\n");
});

test('ensureEnvVar writes the file owner-only, also an existing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mem-env-'));
  const f = join(dir, 'env');
  await ensureEnvVar(f, 'A', '1');
  assert.equal((await stat(f)).mode & 0o777, 0o600);
  const g = join(dir, 'old-env');
  await writeFile(g, 'X="1"\n');
  await chmod(g, 0o644);
  await ensureEnvVar(g, 'MEMORIES_API_KEY', 'k');
  assert.equal((await stat(g)).mode & 0o777, 0o600);
});

test('ensureEnvVar keeps $, " and backslash literal when bash sources the file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mem-env-'));
  const f = join(dir, 'env');
  const key = 'a$HOME"b\\c`d$(x)';
  await ensureEnvVar(f, 'MEMORIES_API_KEY', key);
  const out = execFileSync('bash', ['-c', '. "$1" && printf %s "$MEMORIES_API_KEY"', 'x', f], { encoding: 'utf8' });
  assert.equal(out, key);
});

test('ensureEnvVar refuses a value that cannot be quoted for both bash and docker compose', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mem-env-'));
  const f = join(dir, 'env');
  await assert.rejects(ensureEnvVar(f, 'MEMORIES_API_KEY', "a'b"), /single quote/);
  await assert.rejects(ensureEnvVar(f, 'MEMORIES_API_KEY', 'a\nb'), /line break/);
});
