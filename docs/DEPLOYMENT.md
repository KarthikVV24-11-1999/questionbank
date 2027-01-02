# Putting the question bank online: the owner's checklist

This page is for the owner. It has what to create, what it costs, the commands in order, how to see that it worked, how to make the first administrator, and how to restore. Below the line is a reference for whoever runs the machine afterwards: every setting, the alerts and what each one means.

**What you get.** One free machine at Oracle Cloud (an Ampere, which is an ARM machine, running Ubuntu) with the learner app at one web address and Studio at another, both over HTTPS. Nothing here signs up for anything for you, and nothing in the repository holds a secret: you make the accounts, and the keys are made on the machine and stay there.

**What has been shown, and what has not.** Every push builds the stack, runs it as `production` behind its HTTPS proxy, on an x86 machine and on an ARM one, signs a learner through it and an administrator in to Studio, takes the backup to an S3 server, destroys the database, and restores from that copy alone (the `compose` job). That is the machine, the proxy, the backup and the restore. **Not shown, because nothing here holds your accounts:** that Oracle gives you the machine, that Let's Encrypt gives your two names a certificate, that Amazon SES takes a message from your sender (D120), that your bucket takes the backup, and a browser on the ARM machine (the CI image has no ARM Chrome). Each has a check below, so you see it with your own eyes.

## What it costs, each month

| What | Cost | Note |
|---|---|---|
| The machine (Oracle Cloud "Always Free" Ampere A1: 2 cores and 12 GB is plenty) | **$0** | Oracle asks for a card to prove who you are and charges nothing for Always Free. Check [Oracle's Always Free page](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm) for today's limits: reports in 2026 say the A1 allowance was lowered, and that an instance Oracle sees as idle for a week can be reclaimed. A school's term-time traffic is not idle; a machine nobody uses might be. |
| Disk for the machine | $0 | Inside the free allowance. |
| The bucket for backups (Oracle Object Storage, or Cloudflare R2) | **$0** | A backup is a few megabytes. R2 gives [10 GB free](https://developers.cloudflare.com/r2/pricing/) and Oracle gives a free allowance of its own. Fourteen daily copies fit in either. |
| HTTPS certificates (Let's Encrypt, through the proxy) | $0 | |
| The domain, for the two names | **about $1** | $10 to $15 a year at a registrar, for one domain. The two names are `learn.` and `studio.` in front of it. |
| Mail through Amazon SES | **a few cents** | About [$0.10 to $0.16 per 1,000 messages](https://aws.amazon.com/ses/pricing/). A student gets one message to confirm an address, and one more if they forget the password. |
| **Total** | **about $1 a month** | And a few cents more for each thousand students who register. The only money that must be spent is the domain, once a year. |

If Oracle will not give you a machine ("out of capacity" is common for the free ARM ones, and clears if you try again over a few days, or in another zone), a small ARM or x86 machine from any host runs the same commands. That costs about $5 a month.

## 1. What to create, in this order

The first is the one that takes longest.

1. **Amazon SES, for mail.** The application sends its mail through Amazon SES and nothing else (D120), so you need an AWS account for mail alone. In one region (for example `eu-west-1`): verify a sender (a domain, or one address you own), make an access key for a user allowed `ses:SendEmail` and nothing else, and **ask AWS to take the account out of the sandbox**. In the sandbox SES sends only to addresses you have verified one by one, so a student who registers gets nothing. AWS decides, and the wait is theirs: start it first. You need four things from this: the region, the sender address, the key id and the key's secret.
2. **A domain, and its DNS.** Any registrar. You will point two names at the machine: for example `learn.example.org` for students and `studio.example.org` for teachers and staff.
3. **An Oracle Cloud account**, then in it:
   - **A machine.** Compute, create an instance. Image: **Canonical Ubuntu 24.04** (the ARM one, "aarch64"). Shape: **VM.Standard.A1.Flex**, 2 cores and 12 GB. Give it a public address (reserve it, so it does not change) and your SSH public key.
   - **Firewall rules** (the instance's virtual network, its security list): let in **TCP 22** (only from your own address if you can), **TCP 80** and **TCP 443** (from anywhere). Nothing else. Port 80 must be open: it is how the certificates are issued, and it answers with a redirect to HTTPS.
4. **Two DNS records.** An `A` record for each of the two names, pointing at the machine's public address. Wait until `nslookup learn.example.org` shows it.
5. **A bucket for the backups.** Either:
   - **Oracle Object Storage:** make a private bucket, then a *Customer Secret Key* for your user (this is Oracle's S3-style key; the secret is shown once). The address is `https://<namespace>.compat.objectstorage.<region>.oraclecloud.com`, and the region is the one you picked, such as `eu-frankfurt-1`.
   - **Cloudflare R2:** make a bucket, then an API token with *Object Read & Write* on that bucket. The address is `https://<account id>.r2.cloudflarestorage.com` and the region is `auto`.

   You need: the address, the bucket's name, a key id, the secret, and the region.

## 2. The commands, in order

Everything from here is typed on the machine (`ssh ubuntu@<its address>`).

**1. Put the tools on it.** Docker (with Compose), git, and Node 22 (the two seed commands run on the machine).

```bash
sudo apt-get update && sudo apt-get install -y docker.io docker-compose-v2 git curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
sudo corepack enable
```

**2. Get the code.**

```bash
git clone <the repository> questionbank && cd questionbank
```

**3. Make the settings file, outside the repository.** The first block makes the five secrets, here, and nobody sees them. The second adds your names and your bucket. Put your own values in the second block before you run it.

```bash
sudo install -d -m 700 /etc/questionbank
umask 077
{
  echo "AUTH_SIGNING_KEY=$(openssl rand -base64 32)"
  echo "AUDIT_ANCHOR_KEY=$(openssl rand -base64 32)"
  echo "AUDIT_ADDRESS_KEY=$(openssl rand -base64 32)"
  echo "FORM_PACKAGE_SIGNING_KEY=$(openssl rand -base64 32)"
  echo "QB_DB_PASSWORD=$(openssl rand -hex 18)"
} | sudo tee /etc/questionbank/stack.env >/dev/null
sudo tee -a /etc/questionbank/stack.env >/dev/null <<'EOF'
QB_LEARN_HOST=learn.example.org
QB_STUDIO_HOST=studio.example.org
MAIL_SES_REGION=eu-west-1
MAIL_SENDER=hello@example.org
AWS_ACCESS_KEY_ID=put-the-ses-key-id-here
AWS_SECRET_ACCESS_KEY=put-the-ses-secret-here
QB_BACKUP_ENDPOINT=https://put-the-bucket-address-here
QB_BACKUP_BUCKET=put-the-bucket-name-here
QB_BACKUP_ACCESS_KEY_ID=put-the-bucket-key-id-here
QB_BACKUP_SECRET_ACCESS_KEY=put-the-bucket-secret-here
QB_BACKUP_REGION=put-the-region-here
EOF
```

**Save a copy of this file now, in your password manager or another place that is not this machine.** It holds the only copy of the five keys the backup cannot be read or used without (the signing keys, the audit address key and the database password): if Oracle reclaims an idle machine, the backup is in the bucket and the keys that go with it are gone. Do it again whenever you change a value.

Check the file with `sudo cat /etc/questionbank/stack.env` and fix a value with `sudo nano /etc/questionbank/stack.env`. Do not leave `put-...-here` in it. Every line from now on starts with `docker compose --env-file /etc/questionbank/stack.env -f infra/compose/docker-compose.yml`; the page calls that `$COMPOSE` from here on, so set it once in each session:

```bash
export COMPOSE="sudo docker compose --env-file /etc/questionbank/stack.env -f infra/compose/docker-compose.yml"
```

**4. Build the images.** About ten minutes on the free machine the first time.

```bash
$COMPOSE build
```

**5. Start the database, then make its tables.** Running the second command again changes nothing.

```bash
$COMPOSE up -d --wait postgres
$COMPOSE run --rm --no-deps api node migrate.js
```

**6. Start everything.** The proxy asks Let's Encrypt for the two certificates as it starts. This only works once the two names point at the machine and ports 80 and 443 are open (steps 3 and 4 above); if the proxy does not become healthy, `$COMPOSE logs proxy` says why.

```bash
$COMPOSE up -d --wait
```

**7. Load the syllabus, the exam profiles and the demonstration questions.** Without the first two a student has no exam to choose. Both are safe to run again; the questions are for trying the product, and real content is loaded in Studio.

```bash
corepack pnpm install --frozen-lockfile
set -a && . <(sudo cat /etc/questionbank/stack.env) && set +a
export DATABASE_URL=postgres://postgres:$QB_DB_PASSWORD@127.0.0.1:5432/questionbank
corepack pnpm --filter @questionbank/seed run seed
corepack pnpm --filter @questionbank/seed run seed:items
```

**8. Send one message to an address you can read.** This is the one step nothing in the repository can do for you. Exit 0 means SES took it, which is not delivery: read your inbox. Exit 1 prints what SES said (the sender is not verified, the sandbox does not allow that recipient, the key is wrong) without printing the key. Exit 2 means a mail setting is missing.

```bash
corepack pnpm --filter @questionbank/api mail-smoke you@your-own-address.example
```

**9. Make the first administrator** (below). **10. Set the nightly backup** (below).

## 3. Did it work?

From your own computer, not the machine:

1. `curl -sI https://learn.example.org/` answers `200` and has a `strict-transport-security` line. `curl -sI http://learn.example.org/` answers `308` with a `location` that starts with `https://`. The same two for `studio.example.org`. A certificate warning means Let's Encrypt did not issue one: look at `$COMPOSE logs proxy`.
2. On the machine, `$COMPOSE ps` shows every service `healthy`, and `sudo ss -tlnp | grep -E ':(3000|4173|5432|8080) '` shows each of those four on `127.0.0.1` and none on `0.0.0.0`. From your computer, `nc -vz learn.example.org 5432` must fail. If it does not, stop: the database is reachable, and the firewall is the only thing left between it and the internet.
3. Walk **the smoke path** (further down) in a browser: create an account, read the mail, open the link, sit the check.
4. Open `https://studio.example.org/` and sign in as the administrator you made. You see the Studio's sections.

## 4. The first administrator

Register in the learner app with the address you will use for Studio, and open the link in the message, so the address is confirmed. Then, on the machine:

```bash
set -a && . <(sudo cat /etc/questionbank/stack.env) && set +a
DATABASE_URL=postgres://postgres:$QB_DB_PASSWORD@127.0.0.1:5432/questionbank corepack pnpm --filter @questionbank/api bootstrap-admin you@your-own-address.example
```

It prints that you are now an administrator, and refuses once one exists. Sign in at `https://studio.example.org/`. From there you give other people their roles (author, reviewer, publisher) and their subjects; asking for your password again before a change is how it protects you.

From People you add everyone else by invitation, and there you block, unblock or delete an account, end its sessions or send it a password reset.

**Asking the audit log about an address.** The log keeps no address, only `address:` and an HMAC of it under `AUDIT_ADDRESS_KEY`, on the rows for registering, being added, signing in and being deleted. To find them, make the same line and look for it (the address in lower case):

```bash
set -a && . <(sudo cat /etc/questionbank/stack.env) && set +a
printf '%s' someone@example.org | openssl dgst -sha256 -hmac "$AUDIT_ADDRESS_KEY"
$COMPOSE exec postgres psql -U postgres -d questionbank -c "select occurred_at, action, target_id from platform.audit_record where justification = 'address:<the hex above>' order by occurred_at"
```

A student who has not confirmed their address is sent one reminder after 5 days, and the account is removed 2 days after that (7 days in all). Accounts an administrator added are not.

## AI questions: switching them on

Nothing is sent to a model until these are done, in this order. Each call is billed to your account at the provider.

1. Put the key in the settings file, `ANTHROPIC_API_KEY=...`, and start the stack again (`$COMPOSE up -d --wait`). Give your own account the Publisher role on People.
2. Publish the model and prompt versions this release runs under (the first command of step 7 above; safe to run again, and needed after a release that changes a prompt):

```bash
corepack pnpm --filter @questionbank/seed run seed
```

3. On the Studio's Generate page, set this month's limit.
4. Run the evaluation, which is recorded in your name. Until it passes, no questions can be generated:

```bash
set -a && . <(sudo cat /etc/questionbank/stack.env) && set +a
DATABASE_URL=postgres://postgres:$QB_DB_PASSWORD@127.0.0.1:5432/questionbank corepack pnpm --filter @questionbank/api evaluate-generation you@your-own-address.example
```

## 5. The nightly backup, and how to restore

**What is backed up:** the database and the media files on the volume `qb-media`. **Where:** your bucket, every night at 03:17, kept 14 days (older copies are deleted by the date in their names, and only after the new one is in the bucket and the right size). **Who can read it:** whoever has the bucket's key, so make that key for this bucket alone. A backup holds every student's address, password hash and answers; the bucket must be private, and both providers encrypt what they store.

Set it, and take the first one by hand so you see it work:

```bash
echo '17 3 * * * root cd '"$PWD"' && set -a && . /etc/questionbank/stack.env && set +a && QB_ENV_FILE=/etc/questionbank/stack.env sh infra/compose/backup-offsite.sh >> /var/log/questionbank-backup.log 2>&1' | sudo tee /etc/cron.d/questionbank-backup >/dev/null
sudo sh -c 'cd '"$PWD"' && set -a && . /etc/questionbank/stack.env && set +a && QB_ENV_FILE=/etc/questionbank/stack.env sh infra/compose/backup-offsite.sh'
```

The last line ends with "is in the bucket". Look in the bucket's page of your provider: the file `questionbank-<time>.tar` is there. **Have a night that fails tell you (optional, free).** Make a check at healthchecks.io's free plan (or any service that emails you when its address has not been asked for in a day), give it a period of one day with a few hours' grace, and add its address to the settings file as `QB_BACKUP_PING_URL=https://hc-ping.com/...`. After each copy that is in the bucket and the right size the backup asks that address once; a night that fails asks nothing, so the service emails you. If the address cannot be reached the backup is still kept and the log says so. Without it, **look at the log once a week** (`sudo tail /var/log/questionbank-backup.log`): a night that fails says why, and nothing else tells you.

**To restore** (this REPLACES the database and the media files with the ones in the copy; whatever was written since is gone):

```bash
sudo sh -c 'set -a && . /etc/questionbank/stack.env && set +a && QB_ENV_FILE=/etc/questionbank/stack.env sh infra/compose/offsite.sh list'   # the copies, with sizes
sudo sh -c 'set -a && . /etc/questionbank/stack.env && set +a && QB_ENV_FILE=/etc/questionbank/stack.env sh infra/compose/restore-offsite.sh latest'   # or a name from the list
$COMPOSE up -d --wait
```

Then walk the smoke path. **On a new machine** (the old one is gone): do steps 1 to 5 of "The commands", with **the saved copy of the settings file** (the new machine has none, and a backup cannot be used without its keys), then `restore-offsite.sh latest`, then `up -d --wait`. The copy carries the table of migrations, so the migrator does not run again; the seed does not have to either.

Practise it once, before anyone is invited, on the machine you will use: take a backup, restore from it, walk the smoke path. A backup that has never been restored is a hope.

## 6. What you do by hand, and what is not shown

- Make the accounts and records above (Oracle, the domain, SES, the bucket), and the two settings files' values. Nothing does it for you.
- Run steps 4 to 10 once. After that, only the updates (`git pull`, build, `up -d --wait`; the migrator is step 5).
- Look at the backup log weekly. Nothing pages you: there is no monitoring system here (see "Watching it" in the reference).
- Keep the machine patched (`sudo apt-get update && sudo apt-get upgrade`, now and then) and reboot it when it asks. Docker brings the stack back after a reboot.
- What no run has shown: your machine, your certificates, your SES account, your bucket, and a browser on ARM. The first three are checked by section 3; the fourth by section 5.
- The media store is the machine's own disk (D32), which is why a second machine would not see the first one's files. One machine is what this is.

---

# Reference for whoever runs it

The material below is for the person who operates the machine: the settings, the metrics, the alerts and what each means, the health routes. Commands here use `$COMPOSE` as defined above.

## Every setting the API reads

Set in the environment file. *Secret* means: never written to a file in the repository, never printed in a log, and different on every deployment.

| Variable | Purpose | Secret | Default / note |
|---|---|---|---|
| `DATABASE_URL` | The database. Set by the Compose file for the container, from `QB_DB_PASSWORD`; the host commands above build it themselves. | **yes**, because it holds the password | required |
| `QB_DB_PASSWORD` | The database's password. Read by the Compose file; 36 hex characters from the command in step 2. | **yes** | none: Compose will not start without it |
| `NODE_ENV` | Fixed at `production` by the Compose file. A production process keeps media on the filesystem only with `MEDIA_FILESYSTEM_IN_PRODUCTION` (below), and sends mail only through SES, or to a file with `MAIL_TO_FILES`. | no | `production` |
| `MEDIA_FILESYSTEM_IN_PRODUCTION` | `true` lets a production process keep media on the local disk (there is no object store adapter, D32). The Compose file sets it and puts the files on the volume `qb-media`, which the backup includes. | no | `false`; the Compose file: `true` |
| `MAIL_TO_FILES` | `true` writes each message to a file when SES is not set. For a rehearsal: a message holds a link that signs a person in. | no | `false` |
| `QB_LEARN_HOST`, `QB_STUDIO_HOST` | The two names the proxy serves and gets certificates for. A name ending in `.localhost` is certified by the proxy's own authority, which a browser does not trust unless told to. | no | `learn.localhost`, `studio.localhost`; **set them** |
| `QB_BACKUP_ENDPOINT`, `QB_BACKUP_BUCKET`, `QB_BACKUP_ACCESS_KEY_ID`, `QB_BACKUP_SECRET_ACCESS_KEY`, `QB_BACKUP_REGION`, `QB_BACKUP_PREFIX`, `QB_BACKUP_KEEP_DAYS`, `QB_BACKUP_PING_URL` (optional: one GET after each checked copy, for a service that emails when a night is missed; its address is a secret to keep out of logs) | Read by `infra/compose/offsite.sh` and `backup-offsite.sh`, not by the API. The key and secret are **secret**. | key, secret: **yes** | prefix `questionbank-backups`, keep 14 days |
| `AUTH_SIGNING_KEY` | The key the application's tokens are signed with. At least 32 bytes. | **yes** | none: the process will not start without it |
| `AUDIT_ANCHOR_KEY` | The audit trail's anchor. Must differ from the one above. | **yes** | none |
| `AUDIT_ADDRESS_KEY` | What the audit log hashes an email address under; the log holds no address. Keep it: with a new one, older rows can no longer be searched by address. Must differ from the two above. | **yes** | none: the process will not start without it |
| `FORM_PACKAGE_SIGNING_KEY` | Signs the question packages a device verifies. 32 random bytes, base64. | **yes** | none: without it the package routes answer as unavailable |
| `PUBLIC_URL` | Where the learner app is reached: an origin, no path. The link in a message and the origin the API allows a browser's writes from. | no | Compose: `https://` and `QB_LEARN_HOST`; leave it unless the address is not that |
| `STUDIO_URL` | Where the Studio is reached: an origin, no path. A browser's writes from it are allowed beside the learner app's, since the two share the session cookie (a cookie has no port). | no | Compose: `https://` and `QB_STUDIO_HOST`. |
| `TRUST_PROXY_HOPS` | How many proxies in front of the API may be believed about a client's address. The proxy is one and the app's nginx is the second. Too low and every learner is one source for the rate limits. | no | Compose: `2` |
| `MAIL_SES_REGION` | The SES region, for example `eu-west-1`. | no | all four mail settings or none: some refuses to start and names the missing ones |
| `MAIL_SENDER` | The verified sender address. | no | as above |
| `AWS_ACCESS_KEY_ID` | The SES key's id. | **yes** | as above |
| `AWS_SECRET_ACCESS_KEY` | The SES key's secret. | **yes** | as above |
| `QB_MAIL_DIR` | Where a process without the SES settings writes its messages. Unused when they are set. | no | a volume |
| `ANTHROPIC_API_KEY` | The key AI questions are written with, from the provider's console. Unset, nothing is sent to a model. To see what the models write before switching on: `corepack pnpm --filter @questionbank/api generation:try "projectile motion"` with the key in the shell. It spends money and keeps nothing. | **yes** | none |
| `PORT`, `AUTH_ISSUER`, `AUTH_TOKEN_TTL_SECONDS`, `MEDIA_STORAGE_ROOT`, `LOG_LEVEL` | Set by the Compose file; change them only with a reason. | no | see `.env.example` |
| `MAX_SESSIONS_PER_USER`, `RATE_LIMIT_*` (including `RATE_LIMIT_LEARNING`, `RATE_LIMIT_EVENTS` and `RATE_LIMIT_ATTEMPTS`, the learner routes' allowances, DEC-M8-35: raise the source tier if a school behind one address is refused, and read `qb_refusals_total{code="RATE_LIMITED"}`), `PASSWORD_HASH_*`, `REVIEW_*`, `TIME_ON_ITEM_INTERVAL_CAP_MS`, `BACKGROUND_JOBS_ENABLED`, `GENERATION_PRECHECK_CONFIG` | Tuning. The defaults are the ones the tests run under. | no | see `.env.example`, which also says what each does |

A production process with **none** of the mail settings refuses every send (and, with `MAIL_TO_FILES`, writes a file inside the container instead, which nobody outside could read, so nobody could confirm an address). With **some** it does not start and says which are missing. Check the mail settings before inviting anyone (step 8).

### Sign-in under load

`PASSWORD_HASH_CONCURRENCY` is how many passwords the process hashes at the same moment (1 to 16, default 2). Hashing is CPU work of 160 to 220 ms, so **set it to the host's cores** (leave one for the rest of the API on a small host) and the sign-in rate follows: about two sign-ins per core-second. A class of 200 signing in together on 2 cores clears in about 100 seconds of derive, on 8 cores about 25.

The queue behind it holds 256 and waits at most 15 seconds. Past either, the API answers 503 `Unavailable`, marked retryable. The learner app tries once more, after 1 to 3 s (2 s, jittered so a crowd does not return together), before it tells the person to try again in a minute, and says "this is taking a moment" after 3 s; the worst case is the 15 s hold, the pause and a second 15 s hold, about 33 s, so a refusal that reaches a person means the host is under-provisioned for the moment, not that anything is broken. Watch `qb_refusals_total` for the refusals and raise the setting, or the host, if they recur (D129).

## Metrics

`GET /metrics` on port 3000 answers in the plain text exposition format that Prometheus and anything compatible with it reads: requests and a latency histogram by route and status class, the outbox backlog and the age of its oldest message, the relay's lag (`qb_outbox_relay_seconds_since_drain`), the database pool by state, refusals by tier, and resident memory. It is **unauthenticated**, and what keeps it private is that the API listens on `127.0.0.1` and the learner app's proxy passes `/v1/` and nothing else (a rule in the `fitness` job fails if that changes). A scraper on the same host can read it at `http://127.0.0.1:3000/metrics`. **Your TLS proxy must not pass it either:** pass `/` to port 8080 and nothing to 3000. Nothing in the repository scrapes it, stores it or pages on it (D132).

## Watching it

What exists, and what does not. **Tier 2 (ADR-0013): everything in this section but the first paragraph is a file that has been parsed and never run.** The objectives, the alert rules and the probe are in the repository; nothing here scrapes, evaluates, stores or pages, because there is no monitoring system, no on-call rotation and no receiver for a page, and acceptance criterion 5 (pages per person per week) stays blocked on those (D132).

**Scrape `GET /metrics`** on port 3000 from the host (see Metrics above) with whatever you run; Prometheus, or an agent that reads the text format. `infra/observability/alerts.yaml` is a Prometheus rule file, rendered from `infra/observability/slo.json` by `node tools/observability/render-alerts.mjs` (change an objective, render again; `--check` fails if they differ). It holds, for each of six objectives, the three multiwindow burn-rate alerts (14.4x over an hour and five minutes, 6x over six hours and thirty, 1x over three days and six hours) and two for the absence of data. They have never been loaded by Prometheus, so check them with `promtool check rules infra/observability/alerts.yaml` before relying on them.

**Run the probe** from somewhere that is not the host, every five minutes. It signs in as one account you have made by registering through the app, reads what a learner's home reads, signs out, and exits non-zero naming the step. It needs three variables and a place to write, and holds no credential in the repository:

```bash
PROBE_URL=https://learn.example.org PROBE_EMAIL=probe@example.org PROBE_PASSWORD="$(cat /etc/questionbank/probe-password)" \
  PROBE_TEXTFILE=/var/lib/node_exporter/textfile/questionbank_probe.prom node tools/stack-journey/probe.mjs
```

On a schedule with cron: `*/5 * * * * <the line above>`, or a systemd timer. `PROBE_TEXTFILE` is in the text exposition format (`qb_probe_success`, `qb_probe_duration_seconds{step}`, `qb_probe_last_run_timestamp_seconds`), for a node exporter's textfile collector to pick up, and is what the `probe` objective and the `ProbeAbsent` alert read. The probe's account is a learner like any other: it counts in the learner totals, and its password should not be a person's.

### What a page means

**Tier 3 for the words, and they cannot be tested by behaviour: nobody has been paged, no alert has fired, and what follows is what the metrics and commands say, written before the first time, not learned from one.** What a test can say (`apps/api/src/fitness/observability-rules.spec.ts`) is that every objective in `infra/observability/slo.json` has an entry below with its three parts, and that every `qb_` metric named below is on the `/metrics` page. Whether the first three things are the right three is for the first real page to correct: write what it taught you into the entry.

Commands below run on the host, from the repository, with the Compose prefix of "The commands, in order" (`docker compose --env-file /etc/questionbank/stack.env -f infra/compose/docker-compose.yml`, written `$COMPOSE`). `curl -s localhost:3000/metrics | grep <name>` reads a metric.

**A `ticket` is not a page**: it is the budget being spent at the rate that exhausts it in 28 days, and is read in working hours. A `page` is the first two burn windows of an objective (14.4x over an hour, 6x over six).

#### Runbook: availability

**What a page means.** More than 0.5% of requests are being answered with a server error, fast enough to spend the beta's 3.4 hours of error in days.
**Look at first.** (1) `qb_http_requests_total{status_class="5xx"}` by `route`: one route is a bug, every route is the process or the database. (2) `curl -s localhost:3000/readyz` (it asks the database) and `/healthz`. (3) `qb_db_pool_connections` by `state` (many `waiting` means the pool is exhausted) and `$COMPOSE logs --tail 200 api`, searching for a `correlationId` of a 5xx.
**A false alarm when** the host has just been restarted or deployed (the errors are the minute the process was down and the page clears by itself), or traffic is so low that three errors are a large share (`rate(qb_http_requests_total[1h])` is near zero).

#### Runbook: read-latency

**What a page means.** More than 5% of reads (any `GET`) took longer than 200 ms over the last hour or six.
**Look at first.** (1) `qb_http_request_duration_seconds_bucket` by `route` for `GET` routes: which one is slow. (2) `qb_db_pool_connections{state="waiting"}` and `qb_outbox_depth` (a relay catching up competes for the database). (3) `$COMPOSE exec -T postgres psql -U postgres -d questionbank -c "select pid, state, now() - query_start as age, left(query, 80) from pg_stat_activity where state <> 'idle' order by age desc limit 10"` for the query that is holding things.
**A false alarm when** a class has just signed in together (sign-ins are writes, but their CPU slows reads for the minute they last: `qb_refusals_total` and the hash queue, "Sign-in under load"), or traffic is near zero.

#### Runbook: write-latency

**What a page means.** More than 5% of writes (`POST`, `PATCH`, `PUT`, `DELETE`) took longer than 300 ms.
**Look at first.** (1) `qb_http_request_duration_seconds_bucket` by `route` for the writes: sign-in and registration are writes and hash a password in 160 to 220 ms by design. (2) `qb_refusals_total` by `code`: `RATE_LIMITED` is a limit being hit, and 503 `Unavailable` with the hash queue is the stampede of D129. (3) `qb_db_pool_connections{state="waiting"}`.
**A false alarm when** it is a class signing in together: the writes are slow for about as long as the sign-ins take to drain (about two a second per core, "Sign-in under load"), and the page clears. It is not one when the slow route is not sign-in or registration.

#### Runbook: concept-map-latency

**What a page means.** More than 5% of reads of a learner's concept map took longer than 500 ms: the screen a learner opens to see where they stand is slow.
**Look at first.** (1) `qb_http_request_duration_seconds_bucket{route="GET /v1/learning/concept-map"}`. (2) `qb_outbox_depth` and `qb_outbox_oldest_unrelayed_age_seconds`: the relay writes what the map reads, and a backlog is contention. (3) `qb_db_pool_connections` and the slow-query command under read-latency.
**A false alarm when** the process has just started (cold caches and a cold pool for the first requests) or very few maps have been read in the window.

#### Runbook: relay-freshness

**What a page means.** A message has waited more than a minute for the relay: a submitted run's score, or what a learner's home names next, is not being updated.
**Look at first.** (1) `qb_outbox_relay_seconds_since_drain`: growing means the relay has stopped (the process, a stuck drain), steady near 1 means it is running and behind. (2) `qb_outbox_oldest_unrelayed_age_seconds` and `qb_outbox_depth`: how old and how many. (3) `qb_outbox_dead`: dead letters are messages the relay gave up on, kept for a person, and need reading in `platform.outbox_message` (`dead_at is not null`) before anything is retried.
**A false alarm when** `qb_outbox_unconsumed` is what is growing and nothing else: those are messages of a type nothing consumes (D130), they are not counted in the age above and they are not a delay.

#### Runbook: probe

**What a page means.** The check made from outside, through the proxy, which signs in and reads what a learner's home reads, has failed on more than 1% of its runs: from where a learner is, the app does not work, or the probe cannot tell.
**Look at first.** (1) `qb_probe_success` and `qb_probe_duration_seconds` by `step`: which step failed. (2) Run it by hand, from somewhere that is not the host (the command under "Run the probe"): its exit code names the step. (3) `curl -s localhost:3000/readyz` on the host, then the learner app on 8080 (`curl -sI localhost:8080/`, which is on the host's loopback only): if the host answers and the outside does not, it is the proxy, the certificate or the network, not the API.
**A false alarm when** the probe's own account has been signed out by another sign-in (an account holds one session: one probe, one place) or the probe host has lost the network; `ProbeAbsent` is the alert for a probe that is not running at all.

### Sev-1

A **Sev-1** for this product is one of three things, and nothing slower or smaller is: (1) **an answer is lost**: a learner was told their answers were saved or their run was submitted and they are not in the database, or a submitted run is never scored; (2) **someone sees what is not theirs**: another learner's standing, answers or account, or a question's key or solution before it is released; (3) **nobody can use it**: no learner can sign in or open a run for 30 minutes inside a scheduled mock's window, or for 2 hours at any other time. A slow screen, one learner's trouble, a `ticket` and a failed probe that the host answers are not Sev-1; the third kind is the one an alert on `availability` or `probe` is most likely to be, the first two are found by a person or by `qb_outbox_dead`. Acceptance criterion 3 counts these and only these.

**Where an incident is written.** In the repository, as `docs/incidents/<date>-<what>.md`, one file for each Sev-1 and for any page that taught something: what was seen, the times, what was done, what the entry above should now say. The directory does not exist yet because nothing is deployed to people; the first incident creates it, and adds the file to `docs/README.md`'s index.

## Health

| Route | Question | Answers |
|---|---|---|
| `GET /healthz` on port 3000 | Is the process up? Asks nothing of the database. | 200 `{"status":"ok"}` |
| `GET /readyz` on port 3000 | Can this instance serve a request? Asks the database. | 200, or 503 with the reason |
| `GET /` on port 8080 | Is the learner app served? | the page |

Compose uses the first and the last as the containers' health checks; a load balancer should use `/readyz`.

## The smoke path

After step 8 of "The commands, in order", in a browser, with an address you can read:

1. Open the domain. You are shown a sign-in screen.
2. Create an account. You are told to check your mail.
3. The message arrives (from the sender you verified), with a link. If it does not: the sandbox, the sender, or the key. Run the mail step again and read what it says. "Send it again" on the same screen asks for another.
4. Open the link. The address is confirmed and you are offered the questions about your exam.
5. Choose an exam and the chapters you have studied; start the short diagnostic from the home screen, answer it and finish it.
6. Home names a topic to work on, and says it is "so far".
7. Sign out. You are shown the sign-in screen.

Steps 1, 2, 4, 5, 6 and 7 are what `tools/adversarial/src/stack-journey.ts` does in headless Chrome on the runner, against a stack in production mode behind the proxy (not on ARM, whose runner has no Chrome). Step 3 is the one only a host can show.

## Backups and restoring

The owner's version is section 5 above. This is what the scripts do.

- `backup.sh <file>` makes one tar of `questionbank.dump` (a custom-format `pg_dump`, read back before it is kept) and `media.tar` (the media files and analytics on `qb-media`, not the mail directory). It runs inside the containers, needs no password, and stops nothing.
- `restore.sh <file>` stops the API and the two apps, **replaces the database and the media files**, and says how to start again.
- `offsite.sh put|get|list|size|delete` is the bucket, through a pinned `rclone` image (`QB_RCLONE_IMAGE`), with the settings in the environment and never on a command line. `backup-offsite.sh` is the nightly one: back up, copy, check the copy's size, then delete the copies whose names are more than `QB_BACKUP_KEEP_DAYS` days old, and only names of the form `questionbank-<UTC time>.tar`. `restore-offsite.sh <name | latest>` fetches and restores.

**Tier 1 for the mechanism, Tier 3 for your bucket.** `infra/compose/restore-drill.mjs` runs in CI on every push, on both architectures: it puts a file of its own on the media volume, runs `backup-offsite.sh` to an S3 server it starts (rclone serve s3) (giving the bucket a copy from 2020 and a stranger's file first, and showing the first is deleted and the second is not), destroys the database and the file, deletes the local copy, restores with `restore-offsite.sh latest` alone, counts every table again, finds the file, and runs the learner's journeys on what came back. `infra/compose/offsite.test.mjs` tests the scripts' own logic (a failed upload, or one of the wrong size, deletes nothing; no secret is on a command line). No run holds an Oracle or Cloudflare credential, so that your bucket takes the copy is yours to see (section 5), and a point-in-time recovery does not exist: a day of practice is what a nightly backup can lose (D128).

Do not run `restore-drill.mjs` on a stack that holds real data: it drops the database. To try a copy without touching the live database, fetch it (`offsite.sh get <name> /tmp/x.tar`), unpack it (`tar -xf /tmp/x.tar -C /tmp`), and restore `questionbank.dump` into a second database:

```bash
$COMPOSE exec -T postgres createdb -U postgres qb_check
$COMPOSE exec -T postgres pg_restore -U postgres --dbname=qb_check --exit-on-error --no-owner < /tmp/questionbank.dump
$COMPOSE exec -T postgres psql -U postgres -d qb_check -c 'select count(*) from identity.app_user'
$COMPOSE exec -T postgres dropdb -U postgres qb_check
```

A volume that is gone is restored the same way as a machine that is gone: start the database (`up -d --wait postgres`), run `restore-offsite.sh latest`, then start the rest.

## What this page does not cover

Collecting logs and raising an alert (there is no production observability yet); bounces and complaints from SES (D120); running more than one host (the media files are on one machine's disk, D32); and where the beta finally runs (D118).
