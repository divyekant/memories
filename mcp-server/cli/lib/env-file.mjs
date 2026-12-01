import { mkdir, readFile, appendFile, chmod } from 'node:fs/promises';
import { dirname } from 'node:path';

// The hooks source this file with bash, and `docker compose --env-file` reads it.
// Single quotes keep `$`, `"`, `\` and backticks literal in both readers. Neither
// reader has one escape for a single quote inside single quotes, so refuse it.
function quote(name, value) {
  const v = String(value);
  if (v.includes("'")) throw new Error(`${name}: a value with a single quote cannot go in the env file`);
  if (/[\r\n]/.test(v)) throw new Error(`${name}: a value with a line break cannot go in the env file`);
  return `'${v}'`;
}

export async function ensureEnvVar(filePath, name, value) {
  const line = `${name}=${quote(name, value)}\n`;
  await mkdir(dirname(filePath), { recursive: true });
  let body = '';
  try { body = await readFile(filePath, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const added = !new RegExp(`^${name}=`, 'm').test(body);
  if (added) await appendFile(filePath, line, { mode: 0o600 });
  // The file holds API keys: owner-only, also for a file from an older install.
  await chmod(filePath, 0o600);
  return { added };
}
