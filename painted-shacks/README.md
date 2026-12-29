# Painted Shacks admin, inspector and owner learning apps

Mobile-friendly apps for the Bitcoin Ekasi Painted Shacks project:

- **Admin app** (`/`): shacks, owners, sponsor logos, sponsor contacts, sponsor funding, inspection results, the accounts of inspectors, and **Lightning payouts** to shack owners.
- **Inspector app** (`/inspect`): phone-first. Shacks to inspect (overdue first), a checklist with photos, works with no signal and uploads later. Inspectors never see payments, phone numbers or Lightning addresses.
- **Public dashboard** (`/dashboard`): anyone can open it. Live totals from the three apps (shacks, lessons, inspections, sats paid, sponsor funding, opt-in tip addresses). Read-only; see "Public dashboard" below.
- **Owner learning app** (`/learn`): phone-first, isiXhosa first (English switch). Owners sign in with their shack number and a PIN, read the weekly lesson, pass the quiz, and see the sats they earned this month and their payments.

It runs entirely on our own server. No Supabase, no outside database, no npm packages.

## How it fits together

```
phone / laptop ──HTTPS──> Caddy (web server, certificate)
                             ├── /        -> admin/ (the admin app)
                             ├── /inspect -> inspector/ (the inspector app, works offline)
                             ├── /learn   -> learn/ (the owner learning app)
                             ├── /dashboard -> dashboard/ (public, reads /api/public/dashboard)
                             └── /api/*   -> Node.js server (127.0.0.1:3417)
                                                 ├── SQLite file /var/lib/painted-shacks/painted-shacks.db
                                                 └── inspection photos /var/lib/painted-shacks/photos/YYYY-MM/*.jpg
                                                     (public wall photos in photos/public/*.jpg)
nightly 01:30 -> database copy to /var/backups/painted-shacks (kept 30 days), new photos copied to /var/backups/painted-shacks/photos
```

| Path | What it is |
|---|---|
| `admin/index.html` | The admin app. Plain HTML + JS. |
| `admin/payments.js` | The Payments screens (monthly batches, approval, single payments, reports). |
| `inspector/` | The inspector app: `index.html`, `sw.js` (keeps it working offline), icons. |
| `server/server.js` | The API: sign-in, data, audit log, import, backup download. |
| `server/db.js` | Database tables. Created automatically on first start. |
| `server/payments.js` | Payouts: monthly drafts, approval, sending, checking, funding summary, CSV reports. |
| `server/lightning.js` | Reads any Lightning address (LNURL-pay) and checks the invoice it returns. |
| `server/blink.js` | Talks to the Blink API to pay invoices from Bitcoin Ekasi's wallet. |
| `server/payments.test.js` | Tests with a fake Blink and fake wallets: `node --test --disable-warning=ExperimentalWarning payments.test.js` |
| `deploy/set-blink-key.sh` | Saves the Blink key on the server (root only) and tests it. |
| `learn/` | The owner learning app: `index.html`, `lesson-render.js` (lesson text to phone pages, also used by the admin preview), `sw.js`. |
| `admin/history.js` | Change record (Settings > Change record): who changed what, when, and what it was before. Read only; passwords, PINs and keys are never shown. |
| `server/audit.test.js` | Tests for the change record: `node --test --disable-warning=ExperimentalWarning audit.test.js` |
| `admin/learning.js` | Learning screens: owner progress, lesson editor and review, quiz settings, owner sign-in PINs. |
| `server/learn.js` | Owner sign-in, lessons, quizzes (marked on the server), progress, finished weeks for payouts. |
| `server/learn.test.js` | Tests: `node --test --disable-warning=ExperimentalWarning learn.test.js` |
| `content/lessons-xh-draft.json` | Draft lessons from the isiXhosa Bitcoin Diploma book (CC BY-SA 4.0, My First Bitcoin). Import in Learning > Lessons; they arrive as drafts. |
| `server/admin-user.js` | Add, reset or disable admin accounts from the server's command line. |
| `server/backup.js` | Nightly backup (run by a systemd timer). |
| `deploy/setup-server.sh` | One command that installs or updates everything on Ubuntu. |

Real data (owner Lightning addresses, sponsor contacts) is **not** kept in this public repo. Load it once through Settings > Import data file.

## Public dashboard

`dashboard/index.html` + `accountability.js` is the main page: **Painted Shacks Accountability**, in the format of the team's draft of 25 Nov 2026 (walls, family terms, learning, money in and out, partners, photos). Photos: one public wall photo per shack, chosen on the shack's page in admin (upload, or pick an inspection photo); shown by logo name only. The team fills in the rest in the admin app's **Public report** page (Funding → Costs and public report): signed agreements, the blank agreement link, costs and donations with proof links, walls waiting on payment or under review, the questions list and the draft note. Each sponsor's page has its video post and reach (the reach numbers show only to that paid partner after sign-in, never publicly); each sponsor payment can carry a public proof link. Until a part is filled in, the page keeps the draft's text and made-up numbers, marked SAMPLE or DRAFT 25 NOV (the list `D` at the top of `accountability.js`). Learning switches to real numbers once the first lesson is finished. `/dashboard/accountability/` forwards to it.

### Partner view (paid sponsors only)

Private partner pages (`dashboard/partners/`, `server/partner.js`): each paid sponsor has its own link, `/painted-shacks-paid-partner-<name>` (for example `-aqua`, `-casa`, `-fedi`), and a password, both made by an admin on the sponsor's page (Private partner link). `/dashboard/partners/` only asks people to use their link. They see each family's lessons finished and cleaning inspections passed, by shack number, section and logo only; plus the Lightning address of the families on that partner's own walls (with a Copy button) so it can send them sats; never names, phone numbers or PINs. Access works only while the sponsor's payment status is Paying, checked on every request. The public report shows only totals. Since 9 Dec 2026 (Luthando) owners' Lightning addresses are never public: only paid partners see them, on their private page, unless an admin unticks the box on the owner's page. Phone numbers stay in the admin app.


The live view (`dashboard/live.html`) was removed on 4 Dec 2026; that address now sends visitors to the report. The report calls `GET /api/public/dashboard` every minute. That endpoint (`server/public.js`):

- needs no sign-in and is read-only; it is worked out at most once a minute and kept in memory, so many visitors cost the server almost nothing;
- returns only totals, dates and shack numbers. Never owner names, phone numbers, PINs, notes, inspection photos or payment details;
- never shows an owner's Lightning address (paid partner pages only), and shows a sponsor payment only when "show publicly" is on;
- groups shacks into sections of JCC Camp (Zinyoka, Asazani) by each shack's "Section" field. Admins set them in Shacks > **Sections**, many at once ("1-29" → Zinyoka). There they also set the place name and where each section is (paste the numbers or a link from Google Maps). 

Tests: `node --test --disable-warning=ExperimentalWarning public.test.js`

**On bitcoinekasi.com/painted-shacks (WordPress.com).** Two ways, nothing to change on the server:

1. Link: a button or link to `https://shacks.bitcoinekasi.com/dashboard/` (works on every WordPress plan).
2. Embed: a Custom HTML block with
   `<iframe src="https://shacks.bitcoinekasi.com/dashboard/?embed=1" style="width:100%;height:2600px;border:0" title="Painted Shacks live dashboard" loading="lazy"></iframe>`
   (`?embed=1` hides the dashboard's own top bar). WordPress.com only keeps iframes on plans that allow custom HTML/plugins. The server allows the page to be framed by bitcoinekasi.com and *.wordpress.com only; the admin, inspector and owner apps can never be framed.

The apps' address is `shacks.bitcoinekasi.com` (DNS: an A record `shacks` pointing to the server, added in DigitalOcean under Networking > Domains, because the domain's name servers are there).

## Install or update on the server

```
sudo -i
curl -fsSL https://raw.githubusercontent.com/LuthandoSABTC/bitcoinekasi/main/painted-shacks/deploy/setup-server.sh -o setup-server.sh
bash setup-server.sh shacks.bitcoinekasi.com
```

The server may already run other things. The script stops before changing anything if another program holds the web ports, uses its own Node.js in `/opt/painted-shacks-node`, keeps sites that Caddy already serves, never upgrades or restarts other programs, and never switches a firewall on.

To take the apps out again: `bash /opt/painted-shacks/deploy/remove-painted-shacks.sh`. It removes only what the installer added and keeps the data and backups.

The first name is the main address. Any names after it are older addresses that keep working the same way. The script stops if the main name doesn't point to the server yet (DNS not spread), so the HTTPS certificate isn't tried too early.

Then create your admin account (the command prints a password once):

```
cd /opt/painted-shacks/server && sudo -u painted-shacks DB_PATH=/var/lib/painted-shacks/painted-shacks.db /opt/painted-shacks-node/bin/node --disable-warning=ExperimentalWarning admin-user.js add you@example.com "Your Name"
```

## Install on a server that runs BTCPay Server

BTCPay's own web proxy holds ports 80 and 443 there, so `setup-server.sh` stops. Use this instead, as root:

```
curl -fsSL https://raw.githubusercontent.com/LuthandoSABTC/bitcoinekasi/main/painted-shacks/deploy/setup-btcpay.sh -o setup-btcpay.sh
bash setup-btcpay.sh 89-125-10-59.sslip.io shacks.bitcoinekasi.com
```

- Name every address each time (only the first until the DNS record of the second points to the server).
- The apps run in two containers of their own behind BTCPay's proxy, which also gets the HTTPS certificate. Nothing of BTCPay is edited, and its updates leave the apps in place. The backend can't reach BTCPay's database or Bitcoin node.
- No packages, ports or firewall rules are added. Memory, processor and logs are limited. Pictures and videos stop at 4 GB, or when less than 8 GB of disk is free: the phone then keeps them and tells the inspector.
- Admin accounts: `docker exec -it painted-shacks-app node admin-user.js add you@example.com "Your Name"`
- Log: `docker logs painted-shacks-app`. Update: run the install command again. Take it out: `bash /opt/painted-shacks/deploy/remove-btcpay.sh` (keeps data and backups).
- Where this file says `systemctl stop/start painted-shacks`, use `docker stop/start painted-shacks-app`. The data belongs to user 3417 there: `chown -R 3417:3417 /var/lib/painted-shacks`.

## Inspections

- Add inspectors in the admin app under **Settings > Inspectors and admins**. It shows their password once.
- Each shack is due for an inspection every 30 days: 5 days before the end of the cleaning-check window in Payments > Settings (35 days). Set `INSPECT_EVERY_DAYS` in the service file to override it. Never-inspected shacks count as overdue.
- The checklist is Paint (good / fading / damaged), Logo visible from the road (yes / partly / no), and Shack and yard clean (clean / needs tidying / dirty). Only "clean" passes the pay rule.
  Result: **Needs repaint** if paint is damaged or the logo is not visible, **Needs attention** if paint is fading or the logo is only partly visible, otherwise **Good**.
- The newest inspection sets the shack's "Needs maintenance" flag and moves it between Painted and Needs repaint (other statuses are left alone).
- On the phone, an inspection and its photos are saved in the browser (IndexedDB) first, then sent. Each one has an id made on the phone, so sending twice on bad signal stores it once.
- Photos are shrunk on the phone to at most 1280 px (JPEG, usually 150-300 KB) before upload. The server only accepts JPEG up to 1.5 MB.

## If the server is lost

- **Backups off the server**: on a laptop, run `bash pull-backup.sh root@SERVER-ADDRESS` (in `deploy/`). It copies the nightly backups, videos and pictures every hour, with a key that can only read the backup folder.
- **From a backup file** (`painted-shacks-YYYY-MM-DD.db`): install, stop the app (`systemctl stop painted-shacks`), copy the file to `/var/lib/painted-shacks/painted-shacks.db`, copy `photos`, `lesson-pictures` and `vouchers` next to it, `chown -R painted-shacks: /var/lib/painted-shacks`, start the app. Set the Blink key again.
- **Without a backup** (`server/restore.js`): import the data file in Settings, then bring records back. The inspector app sends the inspections its phone remembers (Done tab), owners' phones offer their finished weeks after sign-in, and Learning > Restore is where an admin approves those or types in others. Restored records keep their original date and are marked Restored. A restored inspection counts for the cleaning rule without its video.

## Security

- Passwords are hashed with scrypt. Sessions are random tokens in an HttpOnly, Secure, SameSite=Strict cookie.
- Login is limited to 10 tries per 15 minutes per IP address.
- Every change needs the app's own request header, which blocks cross-site requests.
- The server only accepts known fields and checks them (dates, numbers, links, Lightning addresses).
- Every change is recorded in `audit_log` (who, when, before, after).
- The API listens on 127.0.0.1 only and runs as its own locked-down system user.
- Inspector accounts can only use the inspector endpoints; every admin endpoint answers "Admins only".
- The Blink key is only in `/etc/painted-shacks/blink.env` (root-only, loaded by systemd). Never in the database, backups, browser or GitHub.
- No payment is sent without an admin approving it with their password. Timers only draft the monthly list and check payments already sent.

## Learning app (owners)

- **Sign-in**: on an owner's page, press *Make app sign-in (PIN)*. The admin sees a 6-digit PIN once and can send it on WhatsApp. Owners sign in with their shack number (or phone number) and the PIN. 5 wrong PINs lock it for 15 minutes. Owners can change their PIN; admins can make a new one or block sign-in.
- **Lessons**: one lesson per week, 20 weeks. Lessons are drafts until an admin publishes them; owners only see published lessons. Learning > Lessons has an editor with pictures, quiz questions and a preview of the phone pages. Lesson text format: `---` new page, `# ` heading, `- ` bullet, `> ` box, `**bold**`.
- **Quiz**: the server picks questions at random (default 4 of the lesson's questions, 3 right to pass) and shuffles the answers, and marks them. The phone never gets the answers first. Right answers are shown only after passing.
- **One lesson a week**: the next lesson opens on the Monday after the last one was finished (can be turned off in Quiz settings).
- **Payouts**: each finished week (lesson read + quiz passed) counts 7,000 sats for that month's payout, up to 4 weeks. Weeks finished on or after the day the monthly batch is drafted count for the next month. The batch takes weeks from the app; *Update weeks from app* brings in late ones. An admin can still change a line by hand.
- **Progress**: Learning > Owner progress shows every owner's weeks done, this month's weeks and sats, where they are now, last activity, and a WhatsApp *Remind* button. Each owner's page shows week-by-week detail.

## Payments (Lightning payouts to owners)

- Owners earn 7,000 sats per finished week (lesson and quiz in the app), up to 28,000 sats a month, plus a 2,000-sat monthly data bonus for anyone with at least one finished week (30,000 in all). Change it under Payments > Settings.
- Monthly data bonus: owners who earned at least one week also get 2,000 sats on the same payment (enough for four SateNet data vouchers), so they can buy their own SateNet internet data (they pay bitcoinekasi@blink.sv over Lightning from their wallet). Set it, or 0 to switch it off, under Payments > Settings. The bonus is shown on each line and in the payouts CSV.
- Learning sats are paid only when **both** are done: the lessons, and a passed cleaning check. The newest inspection of each of the owner's shacks in the 35 days before pay day must say "clean". The payout list shows each shack's check next to the owner. An admin can press **Pay anyway** with a written reason (saved with their name); the line still needs approval. Bonus and correction payments don't need a cleaning check.
- Pay day is the **last Friday** of the month. Two days before, the server drafts that month's list (one line per active owner). Nothing is sent.
- Weeks come from the learning app. An admin checks the weeks per owner, then presses **Approve and send** and types their password. Only then does the server pay.
- Owners can use **any** Lightning address (Blink, Fedi, Aqua, Wallet of Satoshi, Phoenix, Coinos, ...). The server asks the owner's wallet for an invoice of the exact amount (LNURL-pay), checks the amount, and pays it from the Blink wallet. Bitcoin Ekasi pays the network fee.
- Safety: one learning payout per owner per month (database rule); the payment hash is saved before paying, and a payment whose answer was lost is checked with Blink, never sent again; limits per approval, per single payment and per fee; the wallet balance is checked before approving; inspectors can't see payments.
- Statuses: waiting for approval, approved (in queue), sending, paid, failed (retry needs approval again), cancelled.
- Reports: payments CSV (any date range or status, or one batch) and a funding statement CSV (sponsor money in, payouts out, running balance).

Connect the wallet once on the server (it asks for the key without showing it):

```
sudo -i
bash /opt/painted-shacks/deploy/set-blink-key.sh
```

Start with a **Read** only key to test, then use a key with **Read + Write** to send. Use a separate Blink account for payouts that holds about one month of payouts.

## Try it locally

```
cd server && COOKIE_SECURE=0 DB_PATH=./dev.db node server.js
```
and serve `admin/` with any static server that forwards `/api` to port 3417.
