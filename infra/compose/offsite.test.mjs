// The nightly backup, the copy off the machine, and the restore from the copy, run against a stand-in for docker. Nothing here needs Docker, a database or a network: the stand-in is a script
// that answers `docker compose ...` the way the stack would (a dump, a tar of media, a record of what was restored) and `docker run rclone ...` against a directory that stands for the bucket.
// What this proves is the scripts' own logic: what is copied, that the copy is checked before anything is deleted, which names are deleted and which never, that a failure deletes nothing, that the
// restore takes the newest, and that no secret is on a command line. What it cannot prove is that a real bucket accepts the copy: the `compose` job's restore drill puts it in a real S3 server and
// restores from it, and no run here holds an Oracle or Cloudflare credential.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const roots = [];
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

const FAKE_DOCKER = `#!/usr/bin/env node
const { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');
const argv = process.argv.slice(2);
const world = process.env.FAKE_WORLD;
const log = (line) => appendFileSync(join(world, 'calls.log'), line + '\\n');
log(argv.join(' '));
const stdin = () => { try { return readFileSync(0); } catch { return Buffer.alloc(0); } };
if (argv[0] === 'compose') {
  const rest = argv.slice(argv.indexOf('-f') + 2);
  const [verb, ...tail] = rest;
  if (verb === 'exec') {
    const tool = tail.find((word) => ['pg_dump', 'pg_restore', 'dropdb', 'createdb'].includes(word));
    if (tool === 'pg_dump') process.stdout.write(process.env.FAKE_DUMP ?? 'PGDMP-the-database-as-it-was');
    else if (tool === 'pg_restore' && tail.includes('--list')) stdin();
    else if (tool === 'pg_restore') writeFileSync(join(world, 'restored.dump'), stdin());
    else writeFileSync(join(world, tool + '.done'), '');
    process.exit(0);
  }
  if (verb === 'run') {
    const script = tail[tail.length - 1];
    if (script.includes('tar -cf -')) {
      const dir = mkdtempSync(join(tmpdir(), 'fake-media-'));
      mkdirSync(join(dir, 'files'));
      writeFileSync(join(dir, 'files', 'diagram.png'), 'bytes of an image');
      mkdirSync(join(dir, 'analytics'));
      const made = spawnSync('tar', ['-cf', '-', '-C', dir, 'files', 'analytics']);
      process.stdout.write(made.stdout);
      rmSync(dir, { recursive: true, force: true });
    } else if (script.includes('tar -xf -')) {
      writeFileSync(join(world, 'restored-media.tar'), stdin());
    }
    process.exit(0);
  }
  if (verb === 'stop') { writeFileSync(join(world, 'stopped'), tail.join(' ')); process.exit(0); }
  process.exit(0);
}
if (argv[0] === 'run') {
  const mount = argv[argv.indexOf('-v') + 1];
  const host = mount.slice(0, mount.lastIndexOf(':'));
  const image = argv.findIndex((word, at) => at > 0 && /^rclone\\//.test(word));
  const args = argv.slice(image + 1);
  const bucket = join(world, 'bucket');
  const local = (path) => path.startsWith('/data/') ? join(host, path.slice(6)) : path;
  const remote = (path) => join(bucket, path.replace(/^qb:/, ''));
  const [verb] = args;
  if (verb === 'copyto') {
    if (process.env.FAKE_FAIL_PUT === '1' && args[1].startsWith('/data/')) { console.error('NoSuchBucket'); process.exit(1); }
    const [source, target] = [args[1], args[2]];
    const from = source.startsWith('qb:') ? remote(source) : local(source);
    const to = target.startsWith('qb:') ? remote(target) : local(target);
    mkdirSync(join(to, '..'), { recursive: true });
    copyFileSync(from, to);
    if (process.env.FAKE_TRUNCATE_PUT === '1' && target.startsWith('qb:')) writeFileSync(to, readFileSync(to).subarray(0, 5));
    process.exit(0);
  }
  if (verb === 'lsf') {
    const dir = remote(args[args.length - 1]);
    if (existsSync(dir)) for (const name of readdirSync(dir).sort()) process.stdout.write(statSync(join(dir, name)).size + ';' + name + '\\n');
    process.exit(0);
  }
  if (verb === 'deletefile') { rmSync(remote(args[1])); process.exit(0); }
  console.error('the stand-in does not know ' + verb);
  process.exit(3);
}
process.exit(3);
`;

function setup() {
  const world = mkdtempSync(join(tmpdir(), 'qb-offsite-test-'));
  roots.push(world);
  mkdirSync(join(world, 'bucket/questions/questionbank-backups'), { recursive: true });
  const docker = join(world, 'docker');
  writeFileSync(docker, FAKE_DOCKER);
  chmodSync(docker, 0o755);
  const folder = join(world, 'bucket/questions/questionbank-backups');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: world, QB_DOCKER: docker, FAKE_WORLD: world, QB_BACKUP_ENDPOINT: 'https://objects.example.test', QB_BACKUP_BUCKET: 'questions', QB_BACKUP_ACCESS_KEY_ID: 'AKIA-TEST-KEY', QB_BACKUP_SECRET_ACCESS_KEY: 'the-secret-value-9f3a' };
  const run = (script, args = [], extra = {}) => spawnSync('sh', [join(here, script), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
  const put = (name, ageDays = 0) => {
    const file = join(folder, name);
    writeFileSync(file, `an old backup ${name}`);
    if (ageDays > 0) utimesSync(file, new Date(Date.now() - ageDays * 86_400_000), new Date(Date.now() - ageDays * 86_400_000));
  };
  const began = Date.now();
  // fixed at the start of the test, so a name made twice is the same name
  const stamp = (daysAgo) => new Date(began - daysAgo * 86_400_000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { world, folder, run, put, stamp, calls: () => readFileSync(join(world, 'calls.log'), 'utf8') };
}

/** A stand-in for curl that records what it was asked and fails when told to. */
function fakeCurl(world) {
  const curl = join(world, 'curl');
  writeFileSync(curl, `#!/bin/sh\necho "$*" >> "${join(world, 'pings.log')}"\n[ "$FAKE_PING_FAIL" = 1 ] && exit 22\nexit 0\n`);
  chmodSync(curl, 0o755);
  return curl;
}

describe('the nightly backup, copied off the machine', () => {
  it('puts a backup in the bucket, the size of the file, named by its time, and the file on this disk is gone', () => {
    const { folder, run, world } = setup();
    const made = run('backup-offsite.sh');
    assert.equal(made.status, 0, made.stderr + made.stdout);
    const names = readdirSync(folder);
    assert.equal(names.length, 1);
    assert.match(names[0], /^questionbank-\d{8}T\d{6}Z\.tar$/u);
    assert.match(made.stdout, /is in the bucket; 0 older than 14 days deleted/u);
    const listed = spawnSync('tar', ['-tf', join(folder, names[0])], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();
    assert.deepEqual(listed, ['media.tar', 'questionbank.dump']);
    assert.deepEqual(readdirSync(world).filter((name) => name.startsWith('qb-')), [], 'a temporary directory was left behind');
  });

  it('deletes the copies older than fourteen days by the date in their names, and nothing else', () => {
    const { folder, run, put, stamp } = setup();
    put(`questionbank-${stamp(40)}.tar`);
    put(`questionbank-${stamp(14.5)}.tar`);
    put(`questionbank-${stamp(13)}.tar`);
    put(`questionbank-${stamp(1)}.tar`);
    put('questionbank-20200101T000000Z.tar.partial');
    put('notes-from-the-owner.txt', 400);
    put('questionbank-latest.tar', 400);
    const made = run('backup-offsite.sh');
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, /2 older than 14 days deleted/u);
    const left = readdirSync(folder);
    assert.ok(!left.some((name) => name.includes(stamp(40).slice(0, 8)) && name.endsWith('.tar')), 'a 40-day-old copy is still there');
    assert.ok(left.includes(`questionbank-${stamp(13)}.tar`) && left.includes(`questionbank-${stamp(1)}.tar`), 'a recent copy was deleted');
    assert.ok(left.includes('notes-from-the-owner.txt') && left.includes('questionbank-latest.tar') && left.includes('questionbank-20200101T000000Z.tar.partial'), 'a file that is not a backup name was deleted');
  });

  it('keeps for as many days as it is told', () => {
    const { folder, run, put, stamp } = setup();
    put(`questionbank-${stamp(5)}.tar`);
    put(`questionbank-${stamp(2)}.tar`);
    const made = run('backup-offsite.sh', [], { QB_BACKUP_KEEP_DAYS: '3' });
    assert.equal(made.status, 0, made.stderr);
    assert.ok(!readdirSync(folder).includes(`questionbank-${stamp(5)}.tar`));
    assert.ok(readdirSync(folder).includes(`questionbank-${stamp(2)}.tar`));
    assert.equal(run('backup-offsite.sh', [], { QB_BACKUP_KEEP_DAYS: 'a week' }).status, 2);
  });

  it('deletes nothing when the copy did not go: a night that fails keeps every copy that is', () => {
    const { folder, run, put, stamp } = setup();
    put(`questionbank-${stamp(40)}.tar`);
    const made = run('backup-offsite.sh', [], { FAKE_FAIL_PUT: '1' });
    assert.notEqual(made.status, 0);
    assert.deepEqual(readdirSync(folder), [`questionbank-${stamp(40)}.tar`]);
  });

  it('deletes nothing when what arrived is not the size of what was sent', () => {
    const { folder, run, put, stamp } = setup();
    put(`questionbank-${stamp(40)}.tar`);
    const made = run('backup-offsite.sh', [], { FAKE_TRUNCATE_PUT: '1' });
    assert.notEqual(made.status, 0);
    assert.match(made.stderr, /nothing was pruned/u);
    assert.ok(readdirSync(folder).includes(`questionbank-${stamp(40)}.tar`));
  });

  it('pings the address it is given once, after the copy is checked, and does nothing else with it', () => {
    const { run, world } = setup();
    const curl = fakeCurl(world);
    const made = run('backup-offsite.sh', [], { QB_CURL: curl, QB_BACKUP_PING_URL: 'https://checks.example.test/ping/abc' });
    assert.equal(made.status, 0, made.stderr);
    const pings = readFileSync(join(world, 'pings.log'), 'utf8').trim().split('\n');
    assert.equal(pings.length, 1);
    assert.match(pings[0], /https:\/\/checks\.example\.test\/ping\/abc$/u);
    assert.ok(!/(^|\s)(-X|-d|-T|--data\S*|--upload\S*|--request)(\s|$)/u.test(pings[0]), 'the ping is more than a GET');
    assert.ok(!pings[0].includes('the-secret-value-9f3a'), 'the secret was sent to the ping');
  });

  it('sends no ping when no address is set, when the copy did not go, and when what arrived is the wrong size', () => {
    const { run, world } = setup();
    const curl = fakeCurl(world);
    const quiet = run('backup-offsite.sh', [], { QB_CURL: curl });
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.equal(quiet.stderr, '', 'it said something about a ping nobody asked for');
    assert.ok(!existsSync(join(world, 'pings.log')), 'a ping was sent with no address');
    const url = { QB_CURL: curl, QB_BACKUP_PING_URL: 'https://checks.example.test/ping/abc' };
    assert.notEqual(run('backup-offsite.sh', [], { ...url, FAKE_FAIL_PUT: '1' }).status, 0);
    assert.notEqual(run('backup-offsite.sh', [], { ...url, FAKE_TRUNCATE_PUT: '1' }).status, 0);
    assert.ok(!existsSync(join(world, 'pings.log')), 'a night that failed was reported as one that worked');
  });

  it('does not fail a backup that is in the bucket because the ping failed, and says so', () => {
    const { run, world, folder } = setup();
    const curl = fakeCurl(world);
    const made = run('backup-offsite.sh', [], { QB_CURL: curl, QB_BACKUP_PING_URL: 'https://checks.example.test/ping/abc', FAKE_PING_FAIL: '1' });
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stderr, /the ping to QB_BACKUP_PING_URL failed; the backup is in the bucket/u);
    assert.equal(readdirSync(folder).length, 1);
    assert.equal(readFileSync(join(world, 'pings.log'), 'utf8').trim().split('\n').length, 1);
  });

  it('refuses, naming the setting, when one is missing', () => {
    const { run } = setup();
    for (const setting of ['QB_BACKUP_ENDPOINT', 'QB_BACKUP_BUCKET', 'QB_BACKUP_ACCESS_KEY_ID', 'QB_BACKUP_SECRET_ACCESS_KEY']) {
      const made = run('backup-offsite.sh', [], { [setting]: '' });
      assert.equal(made.status, 2, setting);
      assert.match(made.stderr, new RegExp(`${setting} is not set`, 'u'));
    }
  });

  it('never puts the secret on a command line', () => {
    const { run, calls } = setup();
    assert.equal(run('backup-offsite.sh').status, 0);
    assert.ok(calls().length > 0);
    assert.ok(!calls().includes('the-secret-value-9f3a'), 'the secret is in a command line');
    assert.ok(!calls().includes('AKIA-TEST-KEY'), 'the key is in a command line');
  });
});

describe('the restore from the copy', () => {
  it('fetches the newest backup, replaces the database and the media files with what is in it, and needs nothing on this disk', () => {
    const { folder, run, world, stamp } = setup();
    assert.equal(run('backup-offsite.sh', [], { FAKE_DUMP: 'PGDMP-the-newest' }).status, 0);
    const newest = readdirSync(folder)[0];
    writeFileSync(join(folder, `questionbank-${stamp(3)}.tar`), 'not a backup an older one would hold');
    const restored = run('restore-offsite.sh', ['latest']);
    assert.equal(restored.status, 0, restored.stderr);
    assert.match(restored.stdout, new RegExp(`fetched ${newest}`, 'u'));
    assert.equal(readFileSync(join(world, 'restored.dump'), 'utf8'), 'PGDMP-the-newest');
    assert.ok(existsSync(join(world, 'dropdb.done')) && existsSync(join(world, 'createdb.done')), 'the database was not dropped and made again');
    const media = spawnSync('tar', ['-tf', join(world, 'restored-media.tar')], { encoding: 'utf8' }).stdout;
    assert.match(media, /files\/diagram\.png/u);
    assert.match(readFileSync(join(world, 'stopped'), 'utf8'), /api learn studio/u, 'the services that write were not stopped first');
  });

  it('restores a named copy, and refuses one that is not a backup this stack made', () => {
    const { folder, run } = setup();
    const foreign = mkdtempSync(join(tmpdir(), 'qb-foreign-'));
    roots.push(foreign);
    writeFileSync(join(foreign, 'readme.txt'), 'something else');
    spawnSync('tar', ['-cf', join(folder, 'questionbank-20250101T000000Z.tar'), '-C', foreign, 'readme.txt']);
    const refused = run('restore-offsite.sh', ['questionbank-20250101T000000Z.tar']);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /not a backup this stack made/u);
    assert.ok(existsSync(join(folder, 'questionbank-20250101T000000Z.tar')));
  });

  it('says so when the bucket holds no backup', () => {
    const { run } = setup();
    const restored = run('restore-offsite.sh', ['latest']);
    assert.equal(restored.status, 1);
    assert.match(restored.stderr, /no backup in the bucket/u);
  });
});

describe('the local backup and restore', () => {
  it('leaves nothing behind when the dump is empty, and does not write the file', () => {
    const { run, world } = setup();
    const target = join(world, 'out.tar');
    const made = run('backup.sh', [target], { FAKE_DUMP: '' });
    assert.equal(made.status, 1);
    assert.match(made.stderr, /dump is empty/u);
    assert.ok(!existsSync(target) && !existsSync(`${target}.partial`));
  });

  it('writes a tar of the dump and the media, and says how many bytes', () => {
    const { run, world } = setup();
    const target = join(world, 'out.tar');
    const made = run('backup.sh', [target]);
    assert.equal(made.status, 0, made.stderr);
    assert.match(made.stdout, new RegExp(`${statSync(target).size} bytes`, 'u'));
  });
});
