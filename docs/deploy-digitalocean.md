# Deploy DogeMine on a DigitalOcean droplet (Docker + Cloudflare)

This guide takes DogeMine from your Mac to a live site at your own domain, for example `https://dogemine.example.com`.

For real Dogecoin deposits and withdrawals, follow the [pruned-node and Cloudflare installation guide](droplet-node-cloudflare.md). It includes the matching network configuration, wallet backups, the Admin node check and first transactions.

**What you end up with**

```
Visitors ──https──► Cloudflare (your domain, bot protection)
                        │  Cloudflare Tunnel (outbound from the droplet, no open web ports)
                        ▼
                 DigitalOcean droplet
                 └─ Docker Compose
                    ├─ app      DogeMine (Node.js) + SQLite database on the "dogemine-data" volume
                    └─ tunnel   cloudflared, connects the app to Cloudflare
```

- The droplet has **no web ports open**. Cloudflare reaches the app through the tunnel, so nobody can go around Cloudflare's protection, and you don't manage certificates.
- The app restarts by itself after a crash or reboot, runs background jobs every 5 minutes, and makes a backup every day.
- Allow about **1–2 hours** the first time, mostly waiting for DNS and email verification.

Commands that start with `$` run **on your Mac**; commands that start with `#` run **on the droplet** (don't type the `$` or `#`).

---

## Before you start

You need:

1. **Your domain on Cloudflare** (the free plan is fine). If it isn't yet: Cloudflare dashboard → **Add a domain**, then change the nameservers at your registrar to the two Cloudflare shows. Wait until Cloudflare says the domain is **Active**.
2. **A Supabase project**: it sends the email sign-in codes. From **Project Settings → API**, note the **Project URL** and the **publishable (anon) key**.
3. **Email set up** (recommended): follow `docs/email-setup.md` for Resend + Supabase SMTP. You can finish this later; until then Supabase's built-in sender is very limited and notification emails are skipped.
4. **A DigitalOcean account.**
5. **Decide the address** people will use, e.g. `dogemine.example.com` or `example.com`. Use exactly this everywhere below.

---

## Step 1 — Create an SSH key (once, on your Mac)

If you already have `~/.ssh/id_ed25519.pub`, skip to step 2.

```
$ ssh-keygen -t ed25519 -C "you@example.com"
$ cat ~/.ssh/id_ed25519.pub
```

Press Enter to accept the default file; choosing a passphrase is recommended. Copy the line that `cat` prints (it starts with `ssh-ed25519`).

## Step 2 — Create the droplet

In DigitalOcean: **Create → Droplets**.

| Setting | Choose |
|---|---|
| Region | Closest to your users |
| Image | **Ubuntu 24.04 (LTS) x64** |
| Size | **Basic → Regular → 1 GiB / 1 vCPU** ($6/month) is enough to start. 2 GiB ($12) gives more headroom. You can resize later. |
| Authentication | **SSH Key** → **New SSH Key** → paste the line from step 1 |
| Backups | **Enable** (weekly is +20%, about $1.20/month). These are whole-server snapshots, on top of DogeMine's own daily backups. |
| Hostname | `dogemine` |

Click **Create Droplet** and copy its **IPv4 address** (below, `203.0.113.10` stands for it).

## Step 3 — First login and basic security

```
$ ssh root@203.0.113.10
```

Answer `yes` to the fingerprint question the first time. Then, on the droplet:

```
# apt update && apt -y upgrade
# adduser --disabled-password --gecos "" deploy
# usermod -aG sudo deploy
# echo "deploy ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/deploy
# mkdir -p /home/deploy/.ssh && cp ~/.ssh/authorized_keys /home/deploy/.ssh/ && chown -R deploy:deploy /home/deploy/.ssh && chmod 700 /home/deploy/.ssh
# ufw allow OpenSSH && ufw --force enable
# fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
# reboot
```

What this does: installs updates, creates a `deploy` user that signs in with your key, turns on the firewall with only SSH allowed (the site doesn't need any other port), and adds swap so a 1 GiB droplet doesn't run out of memory while building. Ubuntu installs security updates automatically.

Wait a minute, then log in as `deploy` from now on:

```
$ ssh deploy@203.0.113.10
```

## Step 4 — Install Docker

```
# curl -fsSL https://get.docker.com | sudo sh
# sudo usermod -aG docker deploy
# exit
$ ssh deploy@203.0.113.10
# docker compose version
```

The last command should print a version (e.g. `Docker Compose version v2.x`).

## Step 5 — Copy DogeMine to the droplet

From your Mac, in a new Terminal window:

```
$ rsync -av --delete --exclude .dev-data --exclude dist --exclude data --exclude .env --exclude .git \
    ~/Downloads/"DogeMine 2"/ deploy@203.0.113.10:~/dogemine/
```

(Once the project is on GitHub you can use `git clone` and `git pull` on the droplet instead.)

## Step 6 — Create the Cloudflare Tunnel

1. Cloudflare dashboard → **Networking → Tunnels → Create Tunnel**. Name it `dogemine` and create it.
2. Cloudflare shows how to install the connector. You don't need to install anything: just copy the **token**, the long string after `--token` in the command it shows. Keep it secret.
3. Open the tunnel → **Routes → Add route → Published application**:
   - **Hostname**: your address from "Before you start" (subdomain `dogemine`, domain `example.com`, or leave the subdomain empty for the bare domain)
   - **Service**: type **HTTP**, URL **`app:8787`**
   - Save. Cloudflare creates the DNS record for you. If it complains that a record already exists, delete the old A/CNAME record for that name in **DNS → Records** and try again.

The tunnel shows as *Inactive* until step 8 starts it.

## Step 7 — Settings (`.env`)

On the droplet:

```
# cd ~/dogemine
# cp .env.example .env
# chmod 600 .env
# nano .env
```

Fill in at least:

| Setting | Value |
|---|---|
| `DOGEMINE_SITE_URL` | `https://dogemine.example.com` (exactly the address visitors use) |
| `DOGEMINE_OWNER_EMAIL` | Your email: signing in with it opens the full Admin console |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | From Supabase (Before you start, item 2) |
| `CLOUDFLARE_TUNNEL_TOKEN` | The token from step 6 |
| `RESEND_API_KEY`, `DOGEMINE_EMAIL_FROM` | From `docs/email-setup.md` (can wait) |
| `DOGEMINE_OPERATOR_NAME`, `DOGEMINE_CONTACT_EMAIL` | Shown in the Privacy policy and Terms |

Save with **Ctrl+O, Enter**, exit with **Ctrl+X**. Leave the rest for now.

In Supabase, also set **Authentication → URL Configuration → Site URL** to your address.

## Step 8 — Start DogeMine

```
# cd ~/dogemine
# docker compose up -d --build
# docker compose ps
```

The first build takes a minute or two. `docker compose ps` should show **app** as `running (healthy)` and **tunnel** as `running`. Check the app's startup report:

```
# docker compose logs app
```

You should see `DogeMine is running`, your address, and the settings it found. If a required setting is missing or wrong, the app says exactly which one and stops: fix `.env` and run `docker compose up -d` again.

Now open your address in a browser. Sign in with your owner email, go to **Admin → System**, and check that email, bot check, jobs and backups look as you expect.

## Step 9 — Cloudflare protection

In the Cloudflare dashboard for your domain:

1. **SSL/TLS → Edge Certificates**: turn on **Always Use HTTPS**.
2. **Security → Settings → Bot traffic**: turn on **Bot Fight Mode**.
3. **Security rules → Create rule → Rate limiting rule**:
   - Name: `Sign-in`
   - If incoming requests match: **URI Path** *starts with* `/api/auth/`
   - Characteristics: **IP**
   - When rate exceeds: **5 requests per 10 seconds** (the free plan counts over 10 seconds)
   - Action: **Block**, for the longest duration your plan offers
   - Deploy. DogeMine also limits sign-in codes per email and per address on its own; this rule stops floods before they reach the droplet.
4. **Turnstile** (invisible bot check on sign-up): **Turnstile → Add widget**, add your hostname, mode **Managed**. Put the **site key** and **secret key** in `.env` as `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, then run `docker compose up -d`.

## Step 10 — Off-site backups (recommended)

DogeMine already stores a backup every day inside the droplet (kept 30 days). To also keep a copy **outside** the droplet, in DigitalOcean Spaces (from $5/month):

1. DigitalOcean → **Spaces Object Storage → Create Bucket**. Choose a **different region** from the droplet if you can, name it e.g. `dogemine-backups`, keep it **private** (file listing restricted).
2. **Spaces Object Storage → Access Keys → Create Access Key** with access limited to that bucket (read/write/delete). Copy the **access key** and **secret** (the secret is shown once).
3. In `.env`:
   ```
   BACKUP_S3_ENDPOINT=https://ams3.digitaloceanspaces.com   ← your bucket's region
   BACKUP_S3_BUCKET=dogemine-backups
   BACKUP_S3_ACCESS_KEY=…
   BACKUP_S3_SECRET_KEY=…
   ```
4. `docker compose up -d`. The startup report now says `+ off-site in dogemine-backups`. Daily backups (and the removal of copies older than `DOGEMINE_BACKUP_DAYS`) happen in both places. If the off-site upload fails, it shows under **Admin → System → Errors** and the daily backup is marked failed, so you'll notice.

## Step 11 — Uptime alert

Get an email if the site goes down. DigitalOcean includes one free **Uptime** check (Monitoring → Uptime → create check), or use a free service such as UptimeRobot. Point it at:

```
https://dogemine.example.com/healthz
```

It returns `{"ok":true,…}` while the app and database are working.

---

## Everyday tasks

**Look at logs**

```
# cd ~/dogemine
# docker compose logs --tail 100 app
# docker compose logs -f app          (live; Ctrl+C to stop watching)
```

Errors also appear in **Admin → System → Errors**.

**Update to a new version**

1. Back up first:
   ```
   # cd ~/dogemine && docker compose exec app npm run backup
   ```
2. Copy the new code (step 5's `rsync` from your Mac, or `git pull`).
3. Rebuild and restart; database updates (migrations) are applied automatically on start:
   ```
   # docker compose up -d --build
   # docker compose ps && docker compose logs --tail 30 app
   ```
   The site is unavailable for a few seconds while the app restarts.
4. Clean up old images once in a while: `docker image prune -f`.

**Roll back a bad update**: copy the previous version of the code back and run `docker compose up -d --build`. So far, database updates have only added tables and columns, so older code keeps working with the newer database. If something did go wrong with the data, restore the backup from step 1 (below).

**Download a backup to your Mac**

```
# cd ~/dogemine && docker compose exec app ls -lh /data/backups
# docker compose cp app:/data/backups/dogemine-backup-2026-12-08.json ~/
$ scp deploy@203.0.113.10:~/dogemine-backup-2026-12-08.json ~/Downloads/
```

You can also download any stored daily backup from **Admin → System → Backups**. To check a backup on your Mac: `npm run restore -- ~/Downloads/dogemine-backup-….json`.

**Restore after a disaster** (replace the live database with a backup)

```
# cd ~/dogemine
# docker compose exec app npm run restore -- /data/backups/dogemine-backup-2026-12-08.json /data/restored.sqlite
```

Continue only if it prints **Restore rehearsal passed**. Then swap it in:

```
# docker compose stop app
# docker compose run --rm --no-deps --entrypoint sh app -c \
    'cd /data && mkdir -p old && mv dogemine.sqlite* old/ && mv restored.sqlite dogemine.sqlite'
# docker compose up -d
```

The previous database is kept in `/data/old/` until you delete it. Sign-in sessions are not part of backups, so everyone signs in again.

If the whole droplet is lost: create a new one (steps 2–8), copy your newest backup into it (`scp` it to the droplet, then `docker compose cp file.json app:/data/backups/`), and run the restore above. Or restore the droplet from a DigitalOcean backup (Droplet → Backups → Restore).

**Restart or stop**

```
# docker compose restart app
# docker compose down        (stops everything; your data stays in the volume)
```

Never run `docker compose down -v` or `docker volume rm`: `-v` deletes the volume, which holds the database and the daily backups.

**Bigger droplet**: power off the droplet in DigitalOcean, **Resize**, power on. Docker starts DogeMine again by itself.

---

## Troubleshooting

| What you see | What to do |
|---|---|
| Cloudflare error **1033** or **502** | The tunnel can't reach the app. `docker compose ps`: is **app** healthy? Check `docker compose logs app`. In the tunnel's route, the service must be **HTTP** `app:8787`. |
| `docker compose up` says *CLOUDFLARE_TUNNEL_TOKEN is missing* | Add the token from step 6 to `.env`. |
| App stops with *DogeMine cannot start* | The message lists each setting to fix in `.env`. |
| "Invalid request" or 403 when signing in | `DOGEMINE_SITE_URL` must match the browser address exactly (https, with or without `www`). If you serve both `example.com` and `www.example.com`, route only one through the tunnel and add a Cloudflare redirect rule for the other. |
| Sign-in code emails don't arrive | Check Supabase → Authentication → Emails (SMTP settings) and Resend's logs. See `docs/email-setup.md`. |
| Notification emails don't send | **Admin → System → Email** shows the status and recent failures. |
| Out of disk space | `df -h`. Old Docker images: `docker image prune -f`. Logs are already capped at 50 MB. |
