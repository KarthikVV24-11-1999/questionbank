// The restore drill (M8-50, Track V): `node infra/compose/restore-drill.mjs`, run by boot.mjs after the journeys, against the stack it has just booted and used.
//
// It takes the stack as the journeys left it (the database, and the media volume, in which it leaves a file of its own), runs the nightly backup (backup-offsite.sh) to an S3 server it starts for the
// purpose, DESTROYS the database and the file, deletes the copy on this disk, and restores from the copy in the bucket alone (restore-offsite.sh). Then it shows three things: that every table holds the rows it
// held (an exact count of each, compared as one text), that the file is back with the bytes it had, and that a learner who registered, sat the diagnostic and was named a weakness before the backup is still all
// of that after: they sign in with their own password, their exam is chosen, and the map holds what they answered (tools/stack-journey/returning.mjs). Then the stack is started again and the HTTP journey is run
// once more, with a new learner, against the restored database. Before the backup, the bucket is given a copy named for a day in 2020, and the drill shows it was deleted and the new one was not: the 14 days.
//
// The S3 server is rclone's own (`rclone serve s3`), in a container the drill starts on 127.0.0.1:9100 and removes at the end (or the one named by QB_BACKUP_ENDPOINT, with its settings, if they are in the environment). What it is not:
// Oracle Object Storage or Cloudflare R2, which no run here holds a credential for, so that a real bucket takes what this one does is for the owner to see (docs/DEPLOYMENT.md, the first backup).
// What is not proved is registered as D128 in docs/DEBT.md.
//
// What this proves: that these scripts bring back what this stack's journeys made, from a copy that is not on this disk. What it does not: a drill on a host (the owner's, DEPLOYMENT.md), a point-in-time
// recovery, or a restore of a database larger than a few hundred kilobytes.
//
// Needs: the stack up; MAIL_DIR (for the second journey); JOURNEY_LEARNER_FILE (who the first journey made). QB_DOCKER names the docker binary, for a test that stands in for it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const docker = process.env.QB_DOCKER ?? 'docker';
const compose = ['compose', '-f', join(here, 'docker-compose.yml')];
const BASE = process.env.STACK_URL ?? 'http://localhost:8080';
// the S3 server is rclone's own (`rclone serve s3`), from the image the backup scripts already use, so the drill pulls nothing it does not need anyway
const STANDIN_IMAGE = process.env.QB_RCLONE_IMAGE ?? 'rclone/rclone:1.68.2';
const STANDIN_NAME = 'qb-offsite-standin';

/** Every table's exact row count, as one text, in a fixed order: two databases with the same text hold the same number of rows in every table. */
export const FINGERPRINT_SQL = `SELECT string_agg(table_schema || '.' || table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text, E'\\n' ORDER BY table_schema, table_name)
  FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_type = 'BASE TABLE'`;

const sh = (command, args, env = {}) => spawnSync(command, args, { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const step = (name, fn) => {
  const began = performance.now();
  process.stdout.write(`--- ${name}\n`);
  const value = fn();
  const seconds = Math.round((performance.now() - began) / 100) / 10;
  process.stdout.write(`--- ${name}: ${seconds} s\n`);
  timings.push(`${name}: ${seconds} s`);
  return value;
};
const timings = [];
function must(result, what) {
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) throw new Error(`${what} exited ${result.status}\n${(result.stderr ?? '').trim().split('\n').slice(-8).join('\n')}`);
  return result.stdout ?? '';
}
const psql = (sql, database = 'questionbank') => sh(docker, [...compose, 'exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', database, '-At', '-c', sql]);
const fingerprint = () => must(psql(FINGERPRINT_SQL), 'the fingerprint query').trim();

/** Runs a script of this directory with the settings of the bucket. */
const script = (name, args, extraEnv) => sh('sh', [join(here, name), ...args], { QB_DOCKER: docker, ...extraEnv });
const MARKER = 'files/restore-drill-marker.txt';
/** A command in the API's image, in the directory the media volume is mounted at. */
const media = (command) => sh(docker, [...compose, 'run', '--rm', '--no-deps', '-T', '--entrypoint', 'sh', 'api', '-c', `cd /var/media && ${command}`]);

/** A bucket to put the copies in: the one the environment names, or an S3 server the drill starts, which has one bucket and one key. */
function bucket(dir) {
  if (process.env.QB_BACKUP_ENDPOINT !== undefined) return { env: {}, stop: () => undefined, where: process.env.QB_BACKUP_ENDPOINT };
  const secret = randomBytes(12).toString('hex');
  mkdirSync(join(dir, 'data', 'drill'), { recursive: true });
  must(sh(docker, ['run', '-d', '--rm', '--name', STANDIN_NAME, '--network', 'host', '--user', `${process.getuid()}:${process.getgid()}`, '-v', `${join(dir, 'data')}:/data`, STANDIN_IMAGE, 'serve', 's3', '/data', '--addr', '127.0.0.1:9100', '--auth-key', `drill,${secret}`]), 'starting the S3 stand-in');
  for (let attempt = 0; ; attempt += 1) {
    // any answer at all, a refusal included, means it is listening
    if (sh('curl', ['-s', '-o', '/dev/null', 'http://127.0.0.1:9100/']).status === 0) break;
    if (attempt > 60) throw new Error('the S3 stand-in did not come up within a minute');
    sh('sleep', ['1']);
  }
  return {
    env: { QB_BACKUP_ENDPOINT: 'http://127.0.0.1:9100', QB_BACKUP_BUCKET: 'drill', QB_BACKUP_ACCESS_KEY_ID: 'drill', QB_BACKUP_SECRET_ACCESS_KEY: secret, QB_BACKUP_REGION: 'us-east-1' },
    stop: () => sh(docker, ['rm', '-f', STANDIN_NAME]),
    where: 'an S3 server on this machine (rclone serve s3)',
  };
}

export function drill() {
  const dir = mkdtempSync(join(tmpdir(), 'qb-backup-'));
  const standin = bucket(dir);
  try {
    return run(dir, standin);
  } finally {
    standin.stop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // a directory the container wrote into; a runner is thrown away, and a machine's temporary files are cleared
    }
  }
}

function run(dir, standin) {
  const env = standin.env;
  step('stop the services that write', () => must(sh(docker, [...compose, 'stop', 'api', 'learn', 'studio']), 'docker compose stop'));
  const before = step('count every table', fingerprint);
  const tables = before.split('\n').length;
  const rows = before.split('\n').reduce((sum, line) => sum + Number(line.split('=')[1]), 0);
  const marker = randomBytes(24).toString('hex');
  step('put a file of its own on the media volume', () => must(media(`mkdir -p files && echo ${marker} > ${MARKER}`), 'writing the marker file'));

  // an old copy, which the nightly backup is to delete, and a file that is not a backup, which it is not
  step('put an old copy and a stranger in the bucket', () => {
    const old = join(dir, 'questionbank-20200101T000000Z.tar');
    writeFileSync(old, 'a backup from 2020');
    must(script('offsite.sh', ['put', old, 'questionbank-20200101T000000Z.tar'], env), 'putting the old copy');
    const other = join(dir, 'a-note.txt');
    writeFileSync(other, 'not a backup');
    must(script('offsite.sh', ['put', other, 'a-note.txt'], env), 'putting the stranger');
  });
  const nightly = step('the nightly backup', () => must(script('backup-offsite.sh', [], env), 'backup-offsite.sh'));
  const listing = must(script('offsite.sh', ['list'], env), 'listing the bucket');
  const names = listing.trim().split('\n').map((line) => line.split(';')[1]);
  const fresh = names.filter((name) => /^questionbank-(?!20200101)\d{8}T\d{6}Z\.tar$/u.test(name));
  if (fresh.length !== 1) throw new Error(`the bucket should hold one new copy and holds ${fresh.length}: ${names.join(', ')}`);
  if (names.includes('questionbank-20200101T000000Z.tar')) throw new Error('the copy from 2020 is still in the bucket after the nightly backup');
  if (!names.includes('a-note.txt')) throw new Error('the nightly backup deleted a file that is not a backup');
  const bytes = Number(listing.split('\n').find((line) => line.endsWith(`;${fresh[0]}`)).split(';')[0]);
  if (bytes < 10_000) throw new Error(`the backup in the bucket is ${bytes} bytes`);

  step('destroy the database and the file', () => {
    must(psql('DROP DATABASE questionbank WITH (FORCE)', 'postgres'), 'dropping the database');
    // destroyed means it cannot be connected to, not that the command said so
    if (psql('select 1').status === 0) throw new Error('the database is still there after it was dropped');
    must(media(`rm -f ${MARKER}`), 'removing the marker file');
    if (media(`test -e ${MARKER}`).status === 0) throw new Error('the marker file is still there after it was removed');
  });

  step('restore from the bucket, with nothing on this disk to restore from', () => must(script('restore-offsite.sh', ['latest'], env), 'restore-offsite.sh'));
  const after = step('count every table again', fingerprint);
  if (after !== before) {
    const was = new Map(before.split('\n').map((line) => line.split('=')));
    const differs = after.split('\n').filter((line) => was.get(line.split('=')[0]) !== line.split('=')[1]);
    throw new Error(`the restored database differs from the one backed up:\n${differs.slice(0, 10).join('\n') || '(tables missing)'}`);
  }
  const back = media(`cat ${MARKER}`);
  if (back.status !== 0 || back.stdout.trim() !== marker) throw new Error(`the file on the media volume did not come back as it was: ${back.stdout}${back.stderr}`);

  step('start the stack again', () => must(sh(docker, [...compose, 'up', '-d', '--wait']), 'docker compose up'));
  step('the learner from before signs in and finds their own data', () => must(sh('node', [join(root, 'tools/stack-journey/returning.mjs')], { STACK_URL: BASE }), 'returning.mjs'));
  step('the journey over HTTP, with a new learner, on the restored database', () => must(sh('node', [join(root, 'tools/stack-journey/journey.mjs')], { STACK_URL: BASE }), 'journey.mjs'));

  const summary = `RESTORE DRILL: ${tables} tables, ${rows} rows backed up to ${standin.where} (${bytes} bytes), the copy from 2020 deleted and a stranger's file kept, the database and a file dropped, restored from the bucket alone, every table counted the same, the file back, the learner from before signed in and found their answers, a new learner ran the journey.\n${timings.map((line) => `  ${line}`).join('\n')}`;
  process.stdout.write(`\n${summary}\n`);
  return summary;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    drill();
  } catch (error) {
    process.stdout.write(`\nRESTORE DRILL FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
