# DogeMine · beta source handoff

DogeMine is a Dogecoin-themed demo mining site. The shared dashboard buys simulated hashpower with confirmed demo deposits, accrues demo DOGE, and reserves withdrawal requests for owner review. The default fixed rate supports offline accrual. The browser displays balances to six decimal places.

## Start here

Use Node.js 24 and Python 3. Run these commands from the directory containing this file. The build uses Node built-ins and the tests use Node's SQLite module and Python's standard library.

```sh
node --test tests/*.cjs tests/*.mjs
python3 -m unittest discover -s tests -p 'test_*.py'
node scripts/build.mjs
node --check dist/server/index.js
```

### Run everything locally

```sh
npm run dev        # http://localhost:8787  (RESET=1 / npm run dev:reset wipes the local database)
```

`scripts/dev.mjs` runs the real Worker code against a local SQLite file (`.dev-data/`) that stands in for D1, applies the migrations automatically and serves `public/` from disk. Email sign-in is replaced locally: enter any email on the landing page's Email tab and the sign-in code is printed in the terminal. Sign in as `owner@dogemine.local` (or set `DOGEMINE_OWNER_EMAIL`) to get the owner controls. Development only.

Sign-in: the landing page (`public/landing.js`) offers **email** and, when the owner switches it on in Admin → Settings, **Doge wallet**. A wallet sign-up creates a normal server account (`accounts.wallet`) whose sign-up address is its **permanent withdrawal address**: the API and the database (triggers in `0008_wallet_accounts.sql`) refuse any other payout address or any change to it. By default the address alone signs in. With **Require signed message** on, visitors also sign a one-time message in their wallet (Dogecoin Core: File → Sign message), verified server-side by `worker/wallet-auth.mjs` (secp256k1 key recovery, no dependencies). Old demo links (`/?demo=1`, `/#overview`, `/account`) redirect to `/mining-account`. Use `npm run dev` for local work.

## Project map

| Path | Purpose |
|---|---|
| public/ | Landing page (landing.js), dashboard (mining-account.js), owner console (owner-console.js), styles and assets |
| public/assets/ | Artwork, brand assets and icons used by the site |
| worker/accounts.mjs | Email-code authentication, server sessions and request routing |
| worker/mining.mjs | Demo deposits, purchases, referrals, withdrawals and owner actions |
| worker/jobs.mjs | Background jobs: reward crediting, rate polling, cleanup, daily staff summary |
| worker/wallet-auth.mjs | Dogecoin signed-message verification for wallet sign-in |
| worker/email.mjs | Notification emails through Resend (outbox delivered by background jobs) |
| docs/email-setup.md | Step-by-step email setup: Resend domain, Supabase SMTP, sign-in code template, host settings |
| worker/admin.mjs | Owner console data, one section per request with server-side paging and search; balance adjustments and support tickets |
| worker/app.mjs | Request entry point: routing, security headers, error capture |
| worker/errors.mjs | Error log (server, background jobs and browser reports), shown in Admin → System |
| worker/privacy.mjs | "Export my data" and "Delete my account" |
| worker/backups.mjs | Backup format, automatic daily backups to the `BACKUPS` bucket |
| ci/test.yml | Move to `.github/workflows/test.yml` after creating the GitHub repository: runs `npm test` and `npm run build` on every push and pull request |
| worker/rates.mjs | Verified network samples, rate history and contract settlement |
| worker/network.mjs | Public Dogecoin network estimate endpoint (/api/network) |
| drizzle/ | Twelve ordered SQL migrations and migration journal |
| scripts/build.mjs | Builds the Worker with embedded static assets in dist/server/index.js |
| scripts/start.mjs | Production Node.js server (used by the Docker image) |
| scripts/node-runtime.mjs | Shared by the dev and production servers: SQLite + migrations, backup storage (folder, S3/Spaces), static files |
| scripts/backup.mjs, scripts/restore.mjs | Command-line backup and restore |
| Dockerfile, docker-compose.yml, .env.example | Docker image, the app + Cloudflare Tunnel services, and every setting |
| [Live DOGE installation guide](docs/droplet-node-cloudflare.md) | Install the pruned node, connect Cloudflare, verify node health in Admin, and test deposits and payouts |
| docs/deploy-digitalocean.md | Step-by-step: droplet, Docker, Cloudflare Tunnel and protection, backups, updates, restore |
| server/faucetpay.py | Separate operator payout utility capable of real transfers with funded credentials. The hosted demo does not invoke it. |
| tests/ | Ledger, permission, offline accrual, network verification, OTP, wallet, email, bot check, headers, privacy, paging, backup, production-server and payout-timeout tests |

## Hosting and configuration

**Recommended: your own server with Docker.** Follow **docs/deploy-digitalocean.md**: a DigitalOcean droplet running `docker compose` (the app plus a Cloudflare Tunnel), with the database on a Docker volume, background jobs every 5 minutes, daily backups (optionally copied to DigitalOcean Spaces) and migrations applied automatically on start. Settings go in `.env` (copy `.env.example`). Without Docker: `npm start` (scripts/start.mjs) runs the same server on any machine with Node.js 22.13+.

| Command | What it does |
|---|---|
| `npm start` | Production server (refuses to start with missing settings and says which) |
| `npm run backup` | Writes a backup file now (`docker compose exec app npm run backup` on the droplet) |
| `npm run restore -- <backup.json> [out.sqlite]` | Rebuilds and verifies a database from a backup |

**Alternative: Cloudflare Workers.** `npm run build` produces `dist/server/index.js` with a D1 database, an R2 `BACKUPS` bucket and a cron trigger; the settings below apply to both.

**Deploying this version to Workers.** Apply `drizzle/0004_admin_support.sql` through `0011_deposit_switch.sql` (in order) before deploying the code. Email: follow **docs/email-setup.md** (sign-in codes via Supabase SMTP, notifications via `RESEND_API_KEY`, `DOGEMINE_EMAIL_FROM` and `DOGEMINE_SITE_URL`).

| Setting | Purpose |
|---|---|
| `DOGEMINE_OWNER_EMAIL` | The owner. Support and Viewer staff are added in Admin → Team. |
| `DOGEMINE_TRUST_PLATFORM_IDENTITY` | Set to `true` only on a host that strips client-supplied `oai-authenticated-*` headers (the staging Site). Anywhere else leave it unset, or anyone could sign in as the owner by sending those headers. |
| Cron trigger | Schedule the Worker's `scheduled()` handler about every 10 minutes (`*/10 * * * *`). It credits rewards, polls the network rate, removes expired sessions and old error records, emails notifications, sends staff a daily summary and stores the daily backup. |
| `DOGEMINE_JOB_SECRET` | Optional, for hosts without cron: an external scheduler can `POST /api/jobs/run` with `Authorization: Bearer <secret>`. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile bot check on new sign-ins (email code request and the first wallet step). Off unless both are set. Create a widget in Cloudflare → Turnstile for your domain (Managed mode). If Cloudflare can't be reached, sign-in is refused rather than let through. |
| `DOGEMINE_OPERATOR_NAME`, `DOGEMINE_CONTACT_EMAIL` | Shown in the Privacy policy and Terms. The contact email falls back to `DOGEMINE_OWNER_EMAIL`. Have the template pages reviewed before launch. |
| `BACKUPS` (R2 binding) | Optional. A private Cloudflare R2 bucket; background jobs store one backup a day as `dogemine-backup-YYYY-MM-DD.json`. Download copies in Admin → System. |
| `DOGEMINE_BACKUP_DAYS` | How many days of automatic backups to keep (default 30). |

Backups: Admin → System → Download backup now (owner only), plus automatic daily copies when `BACKUPS` is set. Locally they are written to `.dev-data/backups/`. Rehearse a restore locally with `npm run restore -- <backup.json>`, then browse it with `DOGEMINE_DB=<restored.sqlite> npm run dev`.


**Cloudflare in front of the server (recommended).** With Docker the Cloudflare Tunnel does this for you (docs/deploy-digitalocean.md). On other hosts, proxy the domain through Cloudflare (orange cloud) and set SSL/TLS to Full (strict). Turn on Security → Bots → Bot Fight Mode, and add a rate-limiting rule for URI path starts with `/api/auth/` (on the free plan: 5 requests per 10 seconds per IP, action Block). These work alongside the app's own per-email and per-address limits.

**Security headers** are added to every response by the app (content security policy, HSTS over https, frame blocking, no MIME sniffing, strict referrer). If you add a third-party script or font, allow its host in `appCsp` in `worker/app.mjs`.

The included .openai/hosting.json identifies the staging Site. For a separate installation, register the target project and use its own project ID. Configure a persistent D1 binding named DB. Apply migrations in journal order before serving the Worker. Keep staging and production databases separate. The project contains schema and synthetic test data only.

Set these values in the host's runtime configuration:

| Variable | Use |
|---|---|
| SUPABASE_URL | Supabase project URL used for email authentication |
| SUPABASE_PUBLISHABLE_KEY | Public client key for the same Supabase project |
| DOGEMINE_OWNER_EMAIL | Verified email allowed to review requests and manage contracts |

The shared dashboard is at /mining-account. Sites also supports sign-in using its trusted, platform-supplied identity headers. For independent hosting, replace this integration or have a trusted authentication gateway strip incoming identity headers and supply verified identities. Never expose the existing header fallback directly to untrusted traffic.

## Release notes · 2026-11-27

The archive uses staging commit 42363ae0bac9f0c70ca43c13fdac3663ebd032e4. Compared with main commit c71848371c2b1e52bad47e5ca5079d0987cae8fa, the differences are the hosting project ID, OTP form and spacing, auth error handling, and shared-account tests. The database schema, ledger implementation and artwork match. This export did not publish either site.

- Fixed-rate contracts accrue over eligible time and settle on server requests. Owner actions support pause, hold, timed lock, release and retirement with a reason. A hold extends expiry on release.
- Network mode stores rates verified against two sources. Settings changes apply prospectively. Site-wide polling uses a database lease. Unattended sub-hourly scheduling is still open. A stale sample stops new network earnings after two refresh intervals.
- A confirmed purchase can produce a referral commission. A pending withdrawal reserves funds. Declining it releases the reservation and marking it paid records a reference. Hosted transfers remain simulated.
- Wallet sign-ups are server accounts locked to their sign-up address for withdrawals; owners can require a signed message to prove address ownership.
- The standalone Gold Run game was developed separately and is outside this website source snapshot.

## Open beta checks

1. Complete a real email sign-in on staging. Earlier staging logs showed Supabase returning otp_expired. The source of the four-digit email was never confirmed. Staging now expects the full 6–10 digit token. Check Confirm signup and Magic Link templates for {{ .Token }}, verify the sender and use the newest email for the same account. Keep OTPs out of logs and support messages.
2. Configure a suitable transactional sender before inviting a group. Confirm production gets its own environment values and the tested staging auth changes.
3. Exercise the full shared flow with two real staging sessions: deposit, owner confirmation, referral credit, offline earnings, pending withdrawal, approval or decline. Reconcile the ledger and rehearse a hosted database restore.
4. Run fixed-rate invite-only testing first. Add the unattended scheduler and verify a 24-hour closed-browser run, stale-feed behavior and recovery before enabling network mode for testers.

For real deposits and withdrawals on the self-hosted server, see [Dogecoin Core payments](docs/dogecoin-core.md).

### Preview the deposit page locally

Run `npm run dev`, sign in locally, then open http://localhost:8787/mining-account#deposit. The default preview shows a reusable account-specific QR code and copyable preview address. The preview cannot receive coins.

For the older deposit-request demo use `DOGEMINE_DEV_PAYMENTS=demo npm run dev`.
