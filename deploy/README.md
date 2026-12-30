# Single-VM deployment (Expenses + other apps)

One Ubuntu server hosts all application containers. A separately managed
PostgreSQL 17 container provides isolated databases and logins for Expenses,
Pomodoro, and the Inscribed store.
One shared Traefik container handles TLS/routing for all apps via Docker
labels — each app is otherwise independently deployed.

For Expenses, Pomodoro, and the Inscribed store together, start with 2 vCPUs,
4 GB RAM, and the 2 GB swap configured by the bootstrap script. The Inscribed
store currently builds on the VM, while the other apps pull CI-built images.
Watch `docker stats` and `free -m` after deployment and resize before memory is
tight.

## One-time VM setup

```bash
# From this repository, on the new Ubuntu Droplet:
sudo deploy/vm/bootstrap-shared-host.sh

# shared edge proxy
cd /srv/edge
# copy deploy/docker-compose.traefik.yml and deploy/traefik.yml here;
# edit traefik.yml's acme.email to a real address first
docker compose -f docker-compose.traefik.yml up -d
```

Point each app's domain/subdomain DNS A record at the Droplet's IP before
first request — Traefik/Let's Encrypt won't issue a cert until DNS
resolves (it uses the HTTP-01 challenge on port 80).

## Shared PostgreSQL

The host-level Compose file in `deploy/postgres` creates one PostgreSQL 17
container on the `chuma-database` and `db-internal` private Docker networks.
Its initialization script creates a separate database owner and database for
each app. Port 5432 is not published to the host or internet.

## Deploying Expenses

CI builds the images; the VM only pulls them. See
`.github/workflows/ci.yml` (build + push to GHCR, tagged with the commit
SHA) and `.github/workflows/deploy.yml` (SSH to the VM, pin that tag,
verify, roll back on failure).

First-time setup on the VM:

```bash
mkdir -p /opt/apps && cd /opt/apps
git clone <this-repo> expense-tracker && cd expense-tracker
cp .env.prod.example .env.prod
# Set DATABASE_URL for the shared PostgreSQL container.
# Also set JWT_SECRET, NEXTAUTH_SECRET, the domain values, and admin credentials.
cp docker-compose.deploy.yml.example docker-compose.deploy.yml
# Edit the Host(...) rules, cert resolver and network names for this host.

# Restrict the CI deploy key to the deploy wrapper (as root):
install -o root -g root -m 0755 \
  deploy/vm/ssh-forced-command.sh /usr/local/bin/expense-tracker-deploy
# then in /home/deploy/.ssh/authorized_keys, prefix the CI key with:
#   command="/usr/local/bin/expense-tracker-deploy",no-agent-forwarding,\
#   no-port-forwarding,no-pty,no-user-rc,no-X11-forwarding
# Reinstall the wrapper whenever deploy/vm/ssh-forced-command.sh changes;
# it warns on every run while the installed copy is stale.

# First deploy (docker login first if the GHCR package is private):
deploy/vm/deploy.sh <commit-sha>
```

The API reaches the shared PostgreSQL container through `DATABASE_URL` and
runs application migrations during startup. In production it skips migrations flagged as development-only
seeds (see `api/internal/migrations/runner.go`), so fixture accounts with
well-known passwords never land in live data. Compose only manages the
Expenses API and web containers.

Routing is declared directly on the `api`/`web` services via
`traefik.*` labels in `docker-compose.prod.yml` — Traefik picks them up
automatically over the Docker socket (`providers.docker` in
`deploy/traefik.yml`). No shared config file to edit for this app's routes.
Both services expose `/healthz` (the API also at `/api/healthz`) returning
`{"status":"ok","version":"<deployed sha>"}`; container healthchecks, the
Traefik load balancer healthchecks and the deploy verification all use it.

### Redeploy, roll back, inspect

Redeploys happen automatically when CI passes on `main`. Manually:

| What | How |
| --- | --- |
| Deploy a specific SHA | Actions → Deploy → Run workflow, set `image_tag` |
| Roll back one deploy | Actions → Deploy → Run workflow, tick `rollback` |
| Roll back on the VM | `sudo -u deploy deploy/vm/rollback.sh` |
| Current/previous tag | `cat /opt/apps/expense-tracker/.deploy-state` |

`deploy/vm/deploy.sh` pulls both images before touching the running stack,
waits for both containers to report healthy and to serve the expected
version, and restores the previous tag itself if either check fails. It
keeps the last few SHA-tagged images so a rollback never needs the
registry.

## Adding app #2, #3, #4...


Same shape every time, in its own directory under `/opt/apps`:

1. App needs a `Dockerfile` per service and its own
   `docker-compose.prod.yml` — copy this repo's as a template, rename
   `container_name`s and router/service names (must be unique across the
   whole VM — e.g. `app2-api`, `app2-web`) and swap the image names.
2. Set that app's own `Host(...)` rule(s) to its real domain/subdomain in
   its own compose file's labels.
3. Deploy it the same way (CI-built images pulled by tag) — Traefik picks
   up the new routes immediately, no restart of the shared Traefik
   container needed, no downtime for the other apps.

Each app stays fully isolated in its own compose project; the only shared
things are the VM's resources and the one `traefik-public` network + Traefik
instance.

## Keeping copies of the backups elsewhere

With this set up, every backup is also uploaded to storage at another company,
within 15 minutes of being made. It is already encrypted, so that company cannot
read it. The key given to this server can add files but not read or delete them,
and locked files cannot be deleted by anyone who gets hold of it.

These steps are for Backblaze B2, checked on 30 December 2026: the first 10 GB are
free. Anything that understands S3 will do.

1. **Check that `BACKUP_ENCRYPTION_KEY` is saved somewhere other than this
   server.** Without it, no copy can ever be opened.
2. Create an account and turn on two-step sign-in.
3. Create a **private** bucket, with **Object Lock** on and a default retention of
   30 days in **governance** mode. Compliance mode cannot be undone, even by you.
4. Give the bucket a lifecycle rule that hides files 180 days after upload and
   deletes them a day later. The server never deletes copies itself.
5. Create an application key for that bucket only, with **Write Only** access.
   Its secret is shown once.
6. On the VM, add these to `.env.prod`. The endpoint is shown with the bucket.

   ```bash
   BACKUP_COPY_ENDPOINT=https://s3.<region>.backblazeb2.com
   BACKUP_COPY_BUCKET=<bucket name>
   BACKUP_COPY_KEY_ID=<keyID>
   BACKUP_COPY_KEY=<applicationKey>
   ```

7. Restart the API with
   `docker compose -f docker-compose.prod.yml -f docker-compose.deploy.yml up -d api`.
   The backups already there are copied within 15 minutes. In the admin console,
   Backups says which have a copy; `docker logs chuma-api` says why one does not.
8. Download one from Backblaze's website and open it as described below. A copy that
   has never been opened is not yet a backup.

## Restoring a backup

The API makes a backup every night after 02:00 in Lusaka, and the admin console
makes one on request. Of the nightly ones it keeps the last 7 nights, 4 weeks and
6 months; it never deletes one made by hand. It makes none when that would leave
less than 1 GB of disk free. They are encrypted files in the API's
`expenses_backups` volume and, unless copies are set up as above, nowhere else.
Opening one takes the `BACKUP_ENCRYPTION_KEY` it was made with. CI makes a backup with the PostgreSQL tools from this image, restores
it and compares every table, index and constraint. The server commands below are
not run by CI, so rehearse them once before you need them.

Always restore into a **new, empty** database and check it before switching to
it. Never restore over the live one. Run everything on the VM in
`/opt/apps/expense-tracker`; none of it needs the app to be running.

1. Create the empty database, owned by the app's user and named for today, here
   29 December 2026. If it says the database exists, stop and choose another
   name: after an earlier restore, that one may be live.

   ```bash
   docker exec postgres createdb -U postgres -O expenses_user expense_tracker_20261229
   ```

2. Open a shell with the tools, the key and the backups. Use an API image from
   this version or later; `docker images` lists the ones on the server, and
   `docker volume ls` the exact volume name.

   ```bash
   docker run --rm -it --network chuma-database --env-file .env.prod \
     --volume expense-tracker_expenses_backups:/backups:ro --entrypoint sh \
     ghcr.io/dalitsokasonde/expense-tracker-api:<commit-sha>
   ```

3. In that shell, decrypt and restore. The whole file is checked before anything
   is written, so a damaged backup or the wrong key stops here. The restore is all
   or nothing. It asks for the password in `DATABASE_URL`.

   If `/backups` is empty, the volume name was wrong. If the key is refused and
   `.env.prod` has it in quotes, run `export BACKUP_ENCRYPTION_KEY=<key>` without
   them first; this command keeps quotes that the app's own start-up removes.

   ```bash
   ls -l /backups
   ./adminctl decrypt-backup /backups/<file>.dump.enc /tmp/restore.dump
   pg_restore --no-owner --no-acl --exit-on-error --single-transaction \
     --host postgres --username expenses_user --dbname expense_tracker_20261229 \
     /tmp/restore.dump
   ```

4. Still there, check that it holds what you expect, then `exit`. That also
   deletes the decrypted copy.

   ```bash
   psql --host postgres --username expenses_user --dbname expense_tracker_20261229 \
     --command "select count(*), max(transaction_date), max(created_at) from transactions"
   ```

5. Switch to it. Anything entered after the backup stays only in the old database,
   so stop the API first and keep the old database until you are sure.

   ```bash
   docker stop chuma-api
   # In .env.prod, change the database name in DATABASE_URL to expense_tracker_20261229
   docker compose -f docker-compose.prod.yml -f docker-compose.deploy.yml up -d api
   ```

   On startup it applies any migrations newer than the backup. Password changes,
   deactivated users and the record of emails sent also go back to the time of
   the backup, so check those, and expect that a digest may be sent again.

   After a migration that went wrong, first set `IMAGE_TAG` in `.env` to the
   version before it, and leave out `api` at the end so that web changes too. Fix
   or revert that migration before anything is pushed to `main`, which deploys the
   newest code again.

   To go back, put the old database name and `IMAGE_TAG` back and run the last
   command again. Entries made meanwhile stay in the restored database.

### When the server is gone

A backup holds everything people entered, photos included. It does not hold
`.env.prod`, so keep a copy of that file in a password manager: the encryption key
is the one thing in it that cannot be replaced. A new `JWT_SECRET` and
`NEXTAUTH_SECRET` only mean that everyone signs in again.

1. Set up a new server with "One-time VM setup", "Shared PostgreSQL" and
   "Deploying Expenses" above. Use the old `BACKUP_ENCRYPTION_KEY`, and leave the
   `BACKUP_COPY_` settings empty for now, so that backups of the new, empty
   database are not sent to join the real ones.
2. Download the newest backup from the storage company's website, signed in as
   yourself: the server's own key cannot read. Put it in a new folder on the server.
3. Follow the steps above. In step 2, use that folder in place of the volume:
   `--volume /path/to/folder:/backups:ro`.
4. Once the app shows the right data, add the `BACKUP_COPY_` settings and start
   the API again.

To only look inside a backup, on any computer with Go and PostgreSQL 17, run
`go run ./cmd/adminctl decrypt-backup <file> <new file>` in `api/`, with the key in
the environment, then `pg_restore` into an empty local database. The decrypted
file is not protected, so delete it and that database afterwards.

This was rehearsed on 30 December 2026 on a Mac, with made-up data: the app made
and uploaded a backup to a stand-in for the storage company, and the uploaded file
alone brought back every transaction. It has not been done with Docker, on the
server, or with a file from the real storage company.

Rolling the app back to an older image does not undo database migrations, so a
backup is the only way back from a bad one. The backup lists itself as still
running in the restored database; that is expected.

## Notes

- Deploy workflow secrets: `VM_HOST`, `VM_USER`, `VM_SSH_KEY` and
  `VM_SSH_KNOWN_HOSTS`. The last one pins the VM's host key
  (`ssh-keyscan -H <host>` output); without it the workflow falls back to
  trust-on-first-use and emits a warning on every run.
- `.env.prod` is gitignored — create it by hand on the VM (or via your
  deploy pipeline's secrets), never commit it.
- PostgreSQL data lives in the `postgres_data` Docker volume. Deleting the
  Droplet deletes it and the backups there, so set up copies elsewhere (above).
- `letsencrypt/acme.json` holds live TLS private keys — back it up if you
  care about avoiding Let's Encrypt rate limits on a full VM rebuild, and
  never commit it (permissions must stay `600` or Traefik refuses to use it).
- Resource ceiling: watch `docker stats` as you add apps. A noisy one can
  starve the others sharing the Droplet — bump the Droplet size or add
  per-service `deploy.resources.limits` in each compose file if that
  becomes an issue.
