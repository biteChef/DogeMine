# Install DogeMine, Dogecoin Core and Cloudflare Tunnel on one Droplet

Use this guide on a **fresh Ubuntu 24.04 LTS x86-64 DigitalOcean Droplet**. It runs Dogecoin Core 1.14.9 as a systemd service and DogeMine plus cloudflared using the repository’s Docker Compose setup. Start with the private-chain tests in section 4. The live website requires a synchronized mainnet node and a fresh live ledger.

**Where to run commands:** the first SSH command runs on your Mac. Afterwards, use a root Bash shell on the Droplet unless a step says otherwise. If you normally use a sudo account, run `sudo -i` first. Replace example hostnames, email addresses and IPs with your own. The examples use `mine.example.com`.

| Component | Runs where | Address in this guide |
|---|---|---|
| Website | Cloudflare edge | `https://mine.example.com` |
| DogeMine | Node 24 in the app container | `127.0.0.1:8787` |
| Cloudflare Tunnel | Separate connector container | Outbound connection to Cloudflare |
| Dogecoin mainnet RPC | Host systemd service | `127.0.0.1:22555` |
| Disposable test RPC | Temporary host process | `127.0.0.1:28443` |
| Persistent data | App Docker volume and host node directory | SQLite under `/data` in the app; wallet and blocks under `/var/lib/dogecoin` on the host |

**Networking choice:** both containers use Linux host networking in this guide. The app, node RPC and tunnel origin all use loopback. Use the Compose override in section 7 together with these addresses. The repository’s stock bridge-network setup uses a different tunnel origin.

## 1. Create the Droplet and prepare Ubuntu

1. In DigitalOcean choose **Create → Droplets**, Ubuntu 24.04 LTS, **AMD/Intel x86-64**, and a region near your users. A starting allocation for this one-machine setup is **2 vCPUs, 4 GB RAM and about 80 GB SSD**. This is a sizing suggestion; watch disk usage and sync performance. Pruning limits block files. Chainstate, wallet, SQLite, logs, the OS and backups also consume disk.
2. Select SSH-key authentication. If you need a key on your Mac, run `ssh-keygen -t ed25519`, use a new filename if you already have a key, and add the **public** key to DigitalOcean. Keep the private key on the Mac.
3. Attach a **DigitalOcean Cloud Firewall** to this Droplet. Allow inbound **TCP 22 only from your administrative IP**. Keep outbound connectivity available for package downloads, DNS, Dogecoin peers, Supabase and Cloudflare. Tunnel needs outbound port **7844 UDP or TCP**. This setup uses outbound Dogecoin peers and has no public listener for the site or wallet RPC.
4. Connect from the Mac, substituting the real IP. If prompted, verify the Droplet's SSH host key using the DigitalOcean console.

```bash
ssh root@YOUR_DROPLET_IP
```

On the Droplet:

```bash
dpkg --print-architecture       # expect amd64
uname -m                       # expect x86_64
apt-get update
apt-get upgrade -y
apt-get install -y ca-certificates curl git jq openssl nano python3
df -h /
timedatectl status
```

If Ubuntu requests a reboot, reboot and reconnect before continuing. Use a synced system clock.

## 2. Install Docker and clone the private repository

On a fresh Ubuntu installation, add Docker’s official APT repository:

```bash
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
cat >/etc/apt/sources.list.d/docker.sources <<DOCKER
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
DOCKER
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker compose version
docker run --rm hello-world
```

Create a **read-only deploy key** for this server. On a fresh host:

```bash
install -m 0700 -d /root/.ssh
ssh-keygen -t ed25519 -f /root/.ssh/dogemine_deploy -N '' -C dogemine-droplet-readonly
cat /root/.ssh/dogemine_deploy.pub
```

On GitHub open **biteChef/DogeMine → Settings → Deploy keys → Add deploy key**. Paste that public key and leave write access off. Then clone on the Droplet. Verify the GitHub SSH fingerprint against GitHub’s published fingerprints on first connection.

```bash
cat >>/root/.ssh/config <<'SSH'
Host github-dogemine
  HostName github.com
  User git
  IdentityFile /root/.ssh/dogemine_deploy
  IdentitiesOnly yes
SSH
chmod 600 /root/.ssh/config
git clone --branch main git@github-dogemine:biteChef/DogeMine.git /opt/dogemine
cd /opt/dogemine
git log -1 --oneline
test -f drizzle/0015_batch_payouts.sql && echo 'Batch payout migration present'
```

The deposit, batch payout and approval features are on main as of commit `69f18f1916f8b12ac64f0082e85820b55cc44319`. The **Admin → System → Dogecoin Core** panel described below ships with this guide. If you are reading this on a feature branch, merge its pull request and update the checkout before looking for the panel on main.

## 3. Install the Dogecoin daemon and CLI

This pins the same upstream Linux release and SHA-256 used by the project’s integration tests. Stop if the checksum check fails.

```bash
(
  set -eu
  work=$(mktemp -d)
  cd "$work"
  file=dogecoin-1.14.9-x86_64-linux-gnu.tar.gz
  curl -fL --retry 3 "https://github.com/dogecoin/dogecoin/releases/download/v1.14.9/$file" -o "$file"
  echo "4f227117b411a7c98622c970986e27bcfc3f547a72bef65e7d9e82989175d4f8  $file" | sha256sum -c -
  tar -xzf "$file"
  install -m 0755 dogecoin-1.14.9/bin/dogecoind /usr/local/bin/dogecoind
  install -m 0755 dogecoin-1.14.9/bin/dogecoin-cli /usr/local/bin/dogecoin-cli
)
/usr/local/bin/dogecoind -version
/usr/local/bin/dogecoin-cli -version
```

## 4. Run a private node and make your first two transactions

**No purchased DOGE is needed.** Regtest is a private chain whose blocks you create on demand. Its wallet and addresses are separate from your mainnet wallet. Run the following blocks in the **same Bash shell**.

```bash
REGDIR=$(mktemp -d /var/tmp/dogemine-regtest.XXXXXXXX)
chmod 700 "$REGDIR"
(umask 077; cat >"$REGDIR/dogecoin.conf" <<'REG'
regtest=1
server=1
listen=0
prune=2200
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcport=28443
rpcuser=ci
rpcpassword=regtest-only
REG
)
dogecoind -datadir="$REGDIR" -daemon
dtest() { dogecoin-cli -regtest -datadir="$REGDIR" -rpcport=28443 "$@"; }
dtest -rpcwait getblockchaininfo | jq '{chain,pruned,blocks}'
```

Expect `chain: "regtest"` and `pruned: true`. The fixed test credential is for this disposable loopback-only test node. Verify the chain before continuing.

```bash
dtest generate 125 >/dev/null             # mature test coins for the sending wallet
RECEIVER=$(dtest getnewaddress)
TX_ONE=$(dtest sendtoaddress "$RECEIVER" 1.25)
TX_TWO=$(dtest sendtoaddress "$RECEIVER" 2.75)
printf 'First transaction %s\nSecond transaction %s\n' "$TX_ONE" "$TX_TWO"
dtest generate 6 >/dev/null
dtest gettransaction "$TX_ONE" | jq '{txid,confirmations}'
dtest gettransaction "$TX_TWO" | jq '{txid,confirmations}'
dtest getreceivedbyaddress "$RECEIVER" 6
```

**Expected result: 4.00000000 DOGE.** These are transfers to another address in the disposable wallet. They test signing, sending, confirmations and reusing an address. To test **DogeMine’s ledger and payout code** against the same node, run:

```bash
cd /opt/dogemine
docker run --rm --network host \
  -v "$PWD:/work:ro" -w /work \
  -e DOGE_REGTEST_URL=http://127.0.0.1:28443 \
  -e DOGE_RPC_USER=ci -e DOGE_RPC_PASSWORD=regtest-only \
  node:24-slim node --test tests/core-wallet.mjs
dtest stop
```

Look for passing tests for the reusable deposit address, confirmation depth, payment after a lost RPC reply, and the 30-withdrawal batch. The tests use temporary ledgers. **The production `npm start` entry point requires mainnet.** Setting its RPC URL to this test node will trigger a startup error. `npm run dev` shows a non-payable preview QR.

## 5. Start the pruned mainnet node under systemd

Use a dedicated OS user and a new wallet. These initialization commands are for a fresh server; preserve existing configuration and wallet files on an upgrade.

```bash
useradd --system --user-group --home-dir /var/lib/dogecoin --shell /usr/sbin/nologin dogecoin
install -d -m 0700 -o dogecoin -g dogecoin /var/lib/dogecoin
install -d -m 0700 /etc/dogemine
(umask 077; openssl rand -hex 32 > /etc/dogemine/rpc-password)
(
  set -eu
  umask 077
  conf=/var/lib/dogecoin/dogecoin.conf
  test ! -e "$conf"
  cat >"$conf" <<NODE
server=1
daemon=0
listen=0
prune=2200
txindex=0
rpcbind=127.0.0.1
rpcallowip=127.0.0.1
rpcport=22555
rpcuser=dogemine
rpcpassword=$(cat /etc/dogemine/rpc-password)
NODE
  chown dogecoin:dogecoin "$conf"
)
cat >/etc/systemd/system/dogecoind.service <<'UNIT'
[Unit]
Description=Dogecoin Core mainnet node for DogeMine
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=dogecoin
Group=dogecoin
UMask=0077
ExecStart=/usr/local/bin/dogecoind -datadir=/var/lib/dogecoin -printtoconsole
Restart=always
RestartSec=10
TimeoutStopSec=300
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/dogecoin

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now dogecoind
```

Create a short command for local administration. It reads authentication from the protected Core config.

```bash
cat >/usr/local/sbin/dm-node <<'CLI'
#!/bin/sh
exec runuser -u dogecoin -- /usr/local/bin/dogecoin-cli -datadir=/var/lib/dogecoin "$@"
CLI
chmod 755 /usr/local/sbin/dm-node
dm-node -rpcwait getblockchaininfo | jq '{chain,blocks,headers,initialblockdownload,verificationprogress,pruned}'
dm-node getconnectioncount
journalctl -u dogecoind -n 30 --no-pager
```

**Encrypt the new wallet before funding it.** Save the wallet passphrase in your password manager first. Enter it privately at the prompt. Core encrypts the wallet and shuts down; systemd starts it again. Run this once on a new, unencrypted wallet.

```bash
read -rsp 'New wallet passphrase: ' wallet_phrase; echo
printf '%s\n' "$wallet_phrase" | dm-node -stdin encryptwallet
unset wallet_phrase
# After the restart, confirm unlocked_until is present and zero (locked).
dm-node -rpcwait getwalletinfo | jq '{walletversion,unlocked_until}'
```

**Wait for initial sync.** Pruning discards older block files after validation. The initial download still processes historical blocks. The 2,200 MiB target covers block files only. Sync time depends on peers, disk and CPU. While it runs, continue with Cloudflare and Supabase.

```bash
watch -n 30 "dm-node getblockchaininfo | jq '{chain,blocks,headers,initialblockdownload,verificationprogress,mediantime,pruned}'"
```

Press Ctrl+C to stop watching; the service keeps running. Before starting the live app, expect `chain=main`, `pruned=true`, `initialblockdownload=false`, equal blocks and headers, and a recent median block timestamp. The current app checks for a median time within the past hour. Back up the wallet as described in section 10 before accepting deposits.

## 6. Connect your domain, Cloudflare and email sign-in

1. Add your domain to Cloudflare. At your registrar, set the authoritative nameservers to the ones Cloudflare assigns. Wait for the zone to show **Active**. Preserve existing mail and other DNS records when moving DNS.
2. In Cloudflare open **Networking → Tunnels** (or **Zero Trust → Networks → Connectors → Cloudflare Tunnels**). Create a **Cloudflared** tunnel called `dogemine-prod`. Copy the **tunnel token** from its connector setup screen. Compose will start the connector in section 8.
3. In that tunnel, add a **Published application** route. Hostname: your subdomain, for example `mine.example.com`. Service type: **HTTP**. URL: **127.0.0.1:8787**. Cloudflare normally creates the tunnel DNS record automatically. Resolve any pre-existing record for that hostname deliberately. A public A record to the Droplet is unnecessary. Keep API and authenticated pages out of custom cache-everything rules.
4. Create a Supabase project. Enable the Email provider, set the site URL to your HTTPS hostname, and copy the project URL and **publishable key**. Configure custom SMTP for sending sign-in codes to production users. In **Magic link or OTP** and **Confirm signup** email templates, include `{{ .Token }}`. DogeMine expects a typed 6–10 digit code. The owner gets admin access by signing in with the exact configured owner email.
5. Optional: configure Resend for DogeMine’s notification emails. Supabase SMTP sends login codes; the application's Resend API key sends wallet notifications. See [email setup](email-setup.md).

## 7. Connect the containers to the node

Put the local network override outside the Git checkout so it survives updates. This project name, override and checkout location should be used consistently, including after a reboot.

```bash
cat >/etc/dogemine/compose.host.yml <<'YAML'
services:
  app:
    network_mode: host
    environment:
      HOST: 127.0.0.1
      PORT: "8787"
  tunnel:
    network_mode: host
YAML

cat >/usr/local/sbin/dm-compose <<'COMPOSE'
#!/bin/sh
cd /opt/dogemine || exit 1
exec docker compose -p dogemine-prod --env-file .env \
  -f docker-compose.yml -f /etc/dogemine/compose.host.yml "$@"
COMPOSE
chmod 755 /usr/local/sbin/dm-compose
```

Create the app environment once. On an existing install, edit the file in place. Do not overwrite credentials or create a second production ledger.

```bash
cd /opt/dogemine
(
  set -eu
  umask 077
  test ! -e .env
  cp .env.example .env
  chmod 600 .env
  python3 - <<'PY'
from pathlib import Path
env = Path(".env")
values = {
    "DOGE_PAYMENT_MODE": "core",
    "DOGE_RPC_URL": "http://127.0.0.1:22555",
    "DOGE_RPC_USER": "dogemine",
    "DOGE_RPC_PASSWORD": Path("/etc/dogemine/rpc-password").read_text().strip(),
}
lines = env.read_text().splitlines()
env.write_text("\n".join(
    key + "=" + values[key] if (key := line.partition("=")[0]) in values else line
    for line in lines
) + "\n")
PY
)
nano .env
```

Fill in these exact keys. Keep the generated RPC settings. Use a **fresh production app volume**, distinct from the local preview. The server refuses to convert a populated demo ledger into a real-money ledger. For a short initial test you may set `JOB_MINUTES=1`, then return to the default of 5.

| Key | Value |
|---|---|
| `DOGEMINE_SITE_URL` | Public HTTPS origin, e.g. `https://mine.example.com` |
| `DOGEMINE_OWNER_EMAIL` | A mailbox you control |
| `SUPABASE_URL` | Your project URL |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable or legacy anon key |
| `CLOUDFLARE_TUNNEL_TOKEN` | Connector token for this tunnel |
| `DOGE_PAYMENT_MODE` | `core` |
| `DOGE_CONFIRMATIONS` | `6` by default |
| `RESEND_API_KEY`, `DOGEMINE_EMAIL_FROM` | Optional notification delivery |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional sign-in bot check; configure both together |

## 8. Start the website and check all three services

After the node completes sync:

```bash
cd /opt/dogemine
dm-compose config --quiet
dm-compose up -d --build
dm-compose ps
systemctl is-active dogecoind
curl -fsS http://127.0.0.1:8787/healthz | jq
dm-compose logs --tail=40 tunnel
ss -lnt | grep -E ':(22|8787|22555)[[:space:]]'
```

Expect the app to become **healthy** and the tunnel **connected**. Ports 8787 and 22555 should listen on loopback. On your Mac, open `https://mine.example.com` and check the public route:

```bash
curl -fsS https://mine.example.com/healthz
curl -fsS https://mine.example.com/api/public
```

Use your own hostname. Expect `ok:true` and `livePayments:true` respectively. **Healthz checks the web process and SQLite.** For an actual node probe, sign in as owner → **Admin → System → Dogecoin Core → Check now**. Check the timestamp, RPC reachability, network, sync state, block height, headers, pruning, and wallet lock state. A synced node with a locked wallet can see deposits while signing is unavailable. If Core is down when the app starts, the existing startup guard can prevent the dashboard opening. Use `systemctl status dogecoind`, `dm-node getblockchaininfo` and `dm-compose logs --tail=60 app` in that case.

## 9. First live deposit and withdrawal

Do the regtest first. The steps below use **real mainnet DOGE and network fees**. Use an operator-controlled test account, a separate wallet you control and a small amount. Start with automatic withdrawal approval set to **0**.

**Deposit**

1. Open the test account's **Wallet → Deposit**. Verify the mainnet label and copy its reusable address. Compare the full address with the recipient shown in your sending wallet.
2. From your **separate mainnet wallet**, send a small amount (e.g. 1 DOGE if your wallet supports it). Save the txid. If the separate wallet is itself Dogecoin Core, on that wallet's machine you can use the following. Replace the address and verify the chain there first:

```bash
dogecoin-cli getblockchaininfo | jq -r .chain
# Only on the separate funded wallet, after confirming "main":
dogecoin-cli sendtoaddress 'PASTE_VERIFIED_DOGEMINE_DEPOSIT_ADDRESS' 1.00
```

3. On the Droplet enter the public txid and deposit address. Compare these with the wallet UI and observe confirmations:

```bash
read -rp 'Deposit txid: ' deposit_tx
read -rp 'App deposit address: ' deposit_addr
dm-node gettransaction "$deposit_tx" | jq '{txid,confirmations}'
dm-node getreceivedbyaddress "$deposit_addr" 6
```

The node must first see the transaction. After six confirmations **and the next wallet poll**, the account should show a deposit and a mining contract. A deposit purchases hashpower; the deposited principal is spent on the contract. A successful 1 DOGE deposit does **not** create a 1 DOGE withdrawable balance. You can repeat the deposit to the same address to verify separate credits.

**Withdrawal**

1. Use an account with enough **available earnings** above the configured minimum. If this is a brand-new ledger, wait for earnings or use the automatic regtest suite to exercise payouts immediately. Keep a small spendable balance in the dedicated node wallet for the payment **plus its network fee**. The node's balance and the user's available balance are separate checks.
2. The signing wallet must be unlocked when the payout worker signs. On the Droplet this example unlocks it for **15 minutes** without placing the passphrase in shell history or process arguments:

```bash
read -rsp 'Wallet passphrase: ' wallet_phrase; echo
printf '%s\n' "$wallet_phrase" 900 | dm-node -stdin walletpassphrase
unset wallet_phrase
dm-node getwalletinfo | jq '{balance,unconfirmed_balance,unlocked_until}'
```

3. On **Wallet → Withdraw**, enter an address controlled by your **separate** wallet and a small eligible amount. Wallet-sign-in accounts pay only to their registered address. Review and submit. Expect a balance reservation and **Pending**.
4. As owner open **Admin → Withdrawals**. Verify recipient and amount; choose **Approve payout**. Expect **Approved → Sending → Paid** when the next scheduled wallet poll runs. With one request, the default 30-request maximum still sends a partial batch. **Paid** means broadcast. Copy the receipt's transaction ID and check it separately:

```bash
read -rp 'Payout txid: ' payout_tx
dm-node gettransaction "$payout_tx" | jq '{txid,confirmations,fee}'
dm-node walletlock
```

5. Verify receipt in the separate wallet. Once you are comfortable with the manual flow, **Admin → Settings** lets you set the inclusive automatic approval limit and batch size. A 10 DOGE limit automatically approves new requests of 10 DOGE or less. The mainnet worker needs signing access to make future automatic payouts; an encrypted wallet locks after its timeout and after a restart. The app does not store an unlock passphrase. Plan how you will unlock and monitor the hot wallet before enabling unattended approvals.

## 10. Backups, upgrades and troubleshooting

**Back up two different things.** The wallet holds keys, and SQLite maps addresses, users, signed payouts and contracts. Use `backupwallet` for a running Core wallet. On the Droplet:

```bash
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dm-node backupwallet "/var/lib/dogecoin/wallet-$stamp.dat"
install -d -m 0700 /root/dogemine-backups
install -m 0600 "/var/lib/dogecoin/wallet-$stamp.dat" "/root/dogemine-backups/wallet-$stamp.dat"
# After the app is running:
dm-compose exec -T app npm run backup -- "/data/backups/app-$stamp.json"
dm-compose cp "app:/data/backups/app-$stamp.json" "/root/dogemine-backups/app-$stamp.json"
chmod 600 "/root/dogemine-backups/app-$stamp.json"
```

Copy both backups to encrypted off-host storage; securely retain the wallet passphrase and deployment credentials separately. Repeat after wallet encryption and regularly thereafter. A Droplet snapshot alone can be stale or crash-inconsistent. Rehearse restoration in isolation. Before reopening payouts after a restore, reconcile the database with wallet history and outstanding signed transactions. Pruned wallet rescans can require fetching historical blocks again.

**Routine update** after backups:

```bash
cd /opt/dogemine
git pull --ff-only origin main
dm-compose up -d --build
dm-compose ps
curl -fsS http://127.0.0.1:8787/healthz
```

Keep the project name, Docker volume and node wallet stable. `dm-compose down -v` removes the named app volume. Use `dm-compose stop` for an ordinary stop; use `systemctl stop dogecoind` for a clean node shutdown.

| Symptom | Check |
|---|---|
| Tunnel connected, public site gives 502 | Run the loopback health curl, confirm app healthy, and confirm **both** containers use the host-network override. Tunnel route should be HTTP to `127.0.0.1:8787`. |
| Public site unavailable, tunnel disconnected | Check token, tunnel logs, active DNS zone and outbound TCP/UDP 7844. A healthy app is required before Compose starts the connector. |
| App repeatedly restarts | Check required environment values, node RPC credentials, initial sync, pruning, wallet identity and live-ledger startup guard. Use the node CLI independently. |
| Node has zero peers or never syncs | Inspect `dm-node getpeerinfo`, outbound connectivity, clock, free disk and systemd logs. |
| Website shows a preview address | Check `livePayments`, `DOGE_PAYMENT_MODE=core`, and the tunnel target. Recreate the app after updating its environment: `dm-compose up -d --force-recreate app`. |
| No sign-in email or email contains a link | Check Supabase provider, SMTP, sender DNS, rate limits and both token templates. |
| Deposit is confirmed in your sending wallet but no contract yet | Compare chain and address, check confirmations on the receiving node, allow one poll interval, then inspect app logs for payment processing errors. |
| Payout stays in Sending | Check node reachability, wallet unlock time, spendable funds plus fee and app logs. Preserve the database and signed batch; the worker retries the same transaction. Manually resending can pay twice. |
| Healthz is green but payouts fail | Check **Admin → System → Dogecoin Core** and the wallet RPC commands. A reachable node, current chain, spendable funds and signing access are distinct conditions. |

### Reference documentation

[DigitalOcean Droplets](https://docs.digitalocean.com/products/droplets/how-to/create/) · [DigitalOcean Cloud Firewalls](https://docs.digitalocean.com/products/networking/firewalls/) · [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/) · [Dogecoin Core 1.14.9 release](https://github.com/dogecoin/dogecoin/releases/tag/v1.14.9) · [Dogecoin configuration](https://github.com/dogecoin/dogecoin/blob/v1.14.9/share/dogecoin.conf) · [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/) · [Tunnel firewall requirements](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/) · [Supabase email OTP](https://supabase.com/docs/guides/auth/auth-email-passwordless) · [GitHub SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)
