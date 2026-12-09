# Email setup (Resend + Supabase)

DogeMine sends two kinds of email:

| Email | Sent by | Configured in |
|---|---|---|
| **Sign-in codes** (the 6-digit code on the landing page) | Supabase Auth, through SMTP | Supabase dashboard → Authentication → Emails |
| **Notification emails** (deposit confirmed, withdrawal paid, support replied, …) | DogeMine's background jobs, through the Resend API | Settings on your DogeMine host |

Both go through **Resend**, from your own domain. Wallet (Dogecoin address) accounts don't need email at all.

Allow about 30–60 minutes, most of it waiting for DNS.

---

## Before you start

- A **domain you control** where you can add DNS records, e.g. `example.com`. Use a subdomain for sending, such as `mail.example.com`, so your main domain's mail reputation is unaffected.
- The public address DogeMine will run at, e.g. `https://dogemine.example.com`.
- Access to your DogeMine host's settings (environment variables and secrets).

---

## Step 1 — Create a Resend account and verify your domain

1. Sign up at **resend.com**.
2. Go to **Domains → Add Domain** and enter your sending domain (e.g. `mail.example.com`).
3. Resend shows several DNS records (SPF and DKIM). Add each one, exactly as shown, at your DNS provider.
4. Recommended: also add a DMARC record so mailbox providers trust you, for example a TXT record on `_dmarc.example.com` with the value `v=DMARC1; p=none;`
5. Back in Resend, click **Verify**. DNS can take from a few minutes to a few hours. Continue once the domain shows **Verified**.

## Step 2 — Create a Resend API key

1. In Resend go to **API Keys → Create API Key**.
2. Name it `dogemine`, choose **Sending access**, and restrict it to your domain if offered.
3. Copy the key (it starts with `re_`). You'll only see it once. You'll use it twice: in Supabase (step 4) and on your host (step 6).

## Step 3 — Create the Supabase project

1. Sign up at **supabase.com** and create a project (any region close to your users).
2. Open **Project Settings → API Keys** and copy:
   - the **Project URL** (e.g. `https://abcdefgh.supabase.co`) → this is `SUPABASE_URL`
   - the **publishable** key (or the legacy **anon** key) → this is `SUPABASE_PUBLISHABLE_KEY`

   Never use the *secret* / *service_role* key for DogeMine.

## Step 4 — Send Supabase sign-in emails through Resend

1. In Supabase go to **Authentication → Emails → SMTP Settings** and turn on **Enable custom SMTP**.
2. Fill in:

   | Field | Value |
   |---|---|
   | Sender email | `login@mail.example.com` (any address on your verified domain) |
   | Sender name | `DogeMine` |
   | Host | `smtp.resend.com` |
   | Port | `465` (use `587` if 465 is blocked) |
   | Username | `resend` |
   | Password | your Resend API key (`re_…`) |

3. Click **Save**. Supabase checks the connection when you save.

   *Shortcut:* Supabase's **Resend integration** (in Resend: Settings → Integrations → Supabase) can fill these in for you.

4. Go to **Authentication → Rate Limits** and check **emails per hour**. With custom SMTP the default is 30 per hour. Raise it to match how many sign-ins you expect. DogeMine adds its own per-person limit on top (Admin → Settings → Limits & security).

## Step 5 — Make the sign-in email contain a code, not a link

DogeMine asks people to type a code, so the email must contain one.

1. Go to **Authentication → Emails → Templates → Magic link**.
2. Set the **Subject** to: `Your DogeMine sign-in code`
3. Replace the **Body** with:

   ```html
   <h2>Your DogeMine sign-in code</h2>
   <p>Enter this code on the DogeMine sign-in page:</p>
   <p style="font-size:28px;font-weight:bold;letter-spacing:4px">{{ .Token }}</p>
   <p>The code expires soon and works once. If you didn't try to sign in, you can ignore this email.</p>
   ```

4. Save. Do the same for the **Confirm signup** template if new users receive that one first.
5. Under **Authentication → Providers → Email**, make sure Email is enabled. DogeMine accepts codes of 6–10 digits, so any code length works.

## Step 6 — Configure your DogeMine host

Set these on the host that runs DogeMine (on Cloudflare: Worker → Settings → Variables and Secrets; store keys as **secrets**, e.g. `npx wrangler secret put RESEND_API_KEY`).

| Setting | Example | Secret? |
|---|---|---|
| `SUPABASE_URL` | `https://abcdefgh.supabase.co` | no |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` | no (it's a public key) |
| `RESEND_API_KEY` | `re_…` | **yes** |
| `DOGEMINE_EMAIL_FROM` | `DogeMine <notify@mail.example.com>` | no |
| `DOGEMINE_SITE_URL` | `https://dogemine.example.com` | no |
| `DOGEMINE_OWNER_EMAIL` | your own email | no |

Also make sure **background jobs** run (a cron trigger about every 10 minutes, or `DOGEMINE_JOB_SECRET`; see the README). Notification emails go out when the jobs run, so they arrive within a few minutes of the event.

Redeploy after changing settings.

## Step 7 — Test it

1. **Sign-in code:** open your site, choose **Email**, enter your address, and check the code arrives from `login@mail.example.com` and signs you in.
2. **Notification email:** sign in as the owner, go to **Admin → System → Email**. It should say **Connected · Resend**. Click **Send test email**.
3. **Real notification:** with a second account, request a deposit; confirm it as the owner, then click **Run now** under Background jobs. The second account receives "Deposit confirmed".
4. In Resend's **Emails** page you can see every message and whether it was delivered.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| "Email delivery is awaiting configuration" on sign-in | `SUPABASE_URL` or `SUPABASE_PUBLISHABLE_KEY` isn't set on the host. |
| "The email provider restricts delivery to approved addresses" | Custom SMTP isn't enabled in Supabase yet (step 4). The built-in sender only mails your Supabase team. |
| The email has a link instead of a code, or codes are rejected | The Magic link template still uses the link. Use `{{ .Token }}` (step 5) and request a new code. |
| "Too many sign-in codes requested" | DogeMine's limit (Admin → Settings) or Supabase's (Authentication → Rate Limits). |
| Admin shows **Not configured** | `RESEND_API_KEY` or `DOGEMINE_EMAIL_FROM` is missing. |
| Test email fails with "Resend 403 … domain is not verified" | `DOGEMINE_EMAIL_FROM` must use the domain verified in step 1. |
| Emails land in spam | Add the DMARC record (step 1), send from a subdomain, and keep the sender name consistent. |
| Notification emails never arrive, test email works | Background jobs aren't running. Check Admin → System → Background jobs → Last run. |
| Admin shows failed emails | Open **Recent emails** in Admin → System → Email for the exact error. Temporary errors retry automatically (up to 5 times); notifications older than 3 days are not emailed. |

## Testing real email on your own computer

`npm run dev` prints notification emails in the terminal instead of sending them, and prints sign-in codes too. To send real notification emails locally through Resend:

```sh
RESEND_API_KEY=re_… DOGEMINE_EMAIL_FROM="DogeMine <notify@mail.example.com>" npm run dev
```

Sign-in codes are still printed locally. Real sign-in emails only happen on a host connected to Supabase.

## What users control

Each email account has an **Email notifications** switch on its Account page. Turning it off stops all notification emails, including any already waiting. In-app notifications are unaffected. Sign-in codes are always sent, because they're needed to sign in.
