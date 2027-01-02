// Running the steps of `pnpm verify`: each in a process group of its own, so that stopping it stops what it started, and each failing if any test in it was skipped.
import { spawn } from 'node:child_process';

const ANSI = /\u001b\[[0-9;]*m/gu;
// vitest's two summary lines ("Tests  3 passed | 1 skipped (4)"), and node's test runner's, in both of its reporters ("# skipped 1", "ℹ todo 2")
const SKIPPED = [/\b(?:Test Files|Tests)\s+(?:\d+ [a-z ]+\|\s*)*[1-9]\d* (?:skipped|todo)\b/u, /(?:^|\s)(?:#|ℹ) (?:skipped|todo) [1-9]\d*\s*$/u];

/** The summary lines of a test run that say something was not run. */
export const skippedIn = (output) => output.replace(ANSI, '').split('\n').filter((line) => SKIPPED.some((pattern) => pattern.test(line)));

const undo = [];
/** Something to stop or remove at the end, however the run ends. The last registered goes first. */
export const atTheEnd = (fn) => undo.push(fn);
export async function stopEverything() {
  while (undo.length > 0) {
    try {
      await undo.pop()();
    } catch (error) {
      process.stderr.write(`could not clean up: ${error instanceof Error ? error.message : String(error)}\n`);
    }
  }
}

const signalGroup = (child, signal) => {
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false; // the group is gone
  }
};

/** A program that stays up until the run ends. Its output is kept, to be shown if something fails. */
export function start(command, args, { cwd, env }) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = [];
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output.push(chunk.toString()));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  atTheEnd(async () => {
    if (!signalGroup(child, 'SIGTERM')) return;
    const forced = setTimeout(() => signalGroup(child, 'SIGKILL'), 10_000);
    await exited;
    clearTimeout(forced);
  });
  return { child, log: () => output.join('') };
}

/** Runs a step to its end. Rejects if it exits with anything but 0, or if it reports a skipped test. */
export async function run(command, args, { cwd, env = process.env, echo = true } = {}) {
  const inherited = { ...env };
  delete inherited.NODE_TEST_CONTEXT; // a test runner started by a test reports to its parent instead of printing
  const child = spawn(command, args, { cwd, env: inherited, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    stream.on('data', (chunk) => {
      chunks.push(chunk);
      if (echo) out.write(chunk);
    });
  }
  let finished = false;
  atTheEnd(() => {
    if (!finished) signalGroup(child, 'SIGKILL');
  });
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(code ?? signal));
  });
  finished = true;
  const output = Buffer.concat(chunks).toString();
  const what = `${command} ${args.join(' ')}`;
  if (status !== 0) throw new Error(`${what} exited ${status}`);
  const skipped = skippedIn(output);
  if (skipped.length > 0) throw new Error(`${what} skipped tests, and a skipped test counts as a failed one:\n${skipped.join('\n')}`);
  return output;
}
