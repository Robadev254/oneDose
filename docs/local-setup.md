# Run OneDose on your laptop

This guide uses your Debian 13 laptop and the OneDose folder at `~/Desktop/Devstuff/1dose`. Use the local workspace with synthetic data. The [production runbook](production-runbook.md) covers deployment for real patient data.

## Start your existing installation

Open a terminal and run the following from the project folder. These commands use your existing `.env`, database and staff accounts.

```bash
cd ~/Desktop/Devstuff/1dose &&
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" &&
  nvm use &&
  pnpm setup:registration-key &&
  sudo docker compose up -d --wait &&
  pnpm db:migrate &&
  pnpm dev
```

Keep the terminal open while you use the app. Open [OneDose](http://localhost:5173) and sign in with your existing staff account. If your account has Docker access, you can omit `sudo` from the Compose commands.

## Set up a fresh checkout

The laptop already has nvm and Docker Compose v2. OneDose requires Node.js 24.15 or later within the 24 series and pnpm 11.25.0.

```bash
cd ~/Desktop/Devstuff/1dose
. "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
nvm install
nvm use
node --version
pnpm --version
docker compose version
```

If pnpm is missing or reports a different version, run `npm install --global pnpm@11.25.0` after selecting Node 24.

Install the project dependencies and generate the local configuration. If the checkout will reuse your existing OneDose database, bring over your existing `.env` first so it keeps the same database password and registration key. Compose uses the project name `onedose` across checkouts on the same laptop.

```bash
pnpm install --frozen-lockfile --ignore-scripts &&
  pnpm setup:env
```

The setup command creates a private `.env` with local credentials and keeps an existing file. Keep real environment files and credential artifacts out of Git. A newly generated file uses PostgreSQL port `5432`. Your current installation uses `5433`. If you want a fresh checkout to use the same port, set `POSTGRES_PORT=5433` and change the port in `DATABASE_URL` to `5433` before starting Compose. Keep the generated username and password in place.

For a **new, empty database**, apply the schema, load the fictional demo records, and create the first administrator.

```bash
sudo docker compose up -d --wait &&
  pnpm db:migrate &&
  pnpm db:seed &&
  pnpm db:admin
```

Choose a password of 12 to 128 characters when prompted. The default account is `admin` in **Demo Facility**. For a checkout that reuses an initialized database, use your existing account and skip the seed and administrator commands.

Run `pnpm dev`, then open [OneDose](http://localhost:5173). Sign in as `admin` or with your existing staff account. In **Administration → Users**, an administrator can create accounts for workflows such as Reception, Nursing, and Pharmacy.

## Load department training cases

Run `pnpm db:seed:workflows` after migrating a local development database. The command adds seven fictional patient cases in **OneDose Demo Facility** and uses the facility date at installation. Search for `DEMO-CASE` in Patient Directory. Use an existing account with access to the relevant department or create a training account in **Administration → Users**. Accounts starting with `onedose-fixture-` are disabled and identify staff who recorded earlier steps.

| Workspace | Case to open |
| --- | --- |
| Reception and scheduling | `DEMO-CASE-01` has an outpatient booking. `DEMO-CASE-06` has a temporary identity and a waiting queue ticket. |
| Nursing and Clinical EHR | `DEMO-CASE-02` through `DEMO-CASE-05` have recorded vitals and signed notes. |
| Laboratory | `DEMO-CASE-02` has specimen `DEMO-SP-02` awaiting receipt. The specimen detail offers a printable label. |
| Radiology | `DEMO-CASE-03` has a signed imaging order awaiting scheduling. |
| Pharmacy | `DEMO-CASE-04` has a signed training prescription awaiting review. |
| Billing and reporting | `DEMO-INV-04` has a KES consultation charge and a recorded cash payment. |
| Admissions and tasks | `DEMO-CASE-05` awaits bed reservation. `DEMO-CASE-07` occupies `DEMO-OBS-01` and has a completed care task. |
| Stores | `DEMO-PO-01` is ready for receipt. `DEMO-PO-02` has a posted goods receipt. |
| Tech Services | **Training label printer offline** starts unclaimed. Claiming the last unclaimed ticket stops the Support badge's heartbeat. Returning a ticket to the queue restores it. |
| Notifications | Sample deliveries cover queued, sent, failed and cancelled states. |
| Patient Portal preview | The demo administrator can browse a fictional appointment, released result, invoice and account. |

Rerunning the command preserves progress on the cases. To repeat the scenarios from the start, seed a fresh development database.

## Check that it is running

Run these commands in a second terminal while `pnpm dev` is running.

```bash
cd ~/Desktop/Devstuff/1dose
sudo docker compose ps
curl -fsS http://localhost:3000/api/v1/ready
```

The readiness endpoint should return `{"status":"ready","database":"ready"}`. You can also open the [API documentation](http://localhost:3000/api/docs).

| Service | Current laptop address |
| --- | --- |
| Web app | `http://localhost:5173` |
| API | `http://localhost:3000` |
| PostgreSQL | `127.0.0.1:5433` |
| Redis | `127.0.0.1:6379` |
| S3-compatible storage | `http://127.0.0.1:9000` |

## Stop and resume

Press **Ctrl+C** in the `pnpm dev` terminal to stop the web app and API. To stop the supporting containers too, run `sudo docker compose stop` from the project folder. This keeps the database and storage volumes for your next session. To resume, use the existing-installation commands above.

## Test password reset email locally

From the project folder, run `pnpm install --frozen-lockfile --ignore-scripts` and `pnpm db:migrate`. Start the local inbox with `sudo docker compose --profile local-mail up -d --wait`. Set the following in your local `.env` and restart `pnpm dev`.

```dotenv
SMTP_URL=smtp://127.0.0.1:1025
MAIL_FROM=onedose@example.test
```

Add or edit a synthetic staff account in **Administration → Users** and set its **Recovery email**. For a bootstrap administrator, set the address from a terminal with database maintenance access. Replace the example address and, for a non-default administrator, set `ONEDOSE_ADMIN_USERNAME` and `ONEDOSE_ADMIN_FACILITY` too.

```bash
ONEDOSE_ADMIN_EMAIL=admin@example.test pnpm db:admin-email
```

After three consecutive failed sign-ins, the account requires a password reset. Enter its registered address in the recovery form and open the message in the [Mailpit inbox](http://localhost:8025). The link expires after 30 minutes and can be used once. After setting a new password, sign in again. Mailpit captures the message on your laptop. [Mailpit usage](https://mailpit.axllent.org/docs/usage/)

## Common startup problems

| Symptom | What to check |
| --- | --- |
| `pnpm: command not found` or an unsupported Node version | Load nvm and run `nvm use` from the project directory. Install the pinned pnpm version if needed. |
| Docker daemon is unavailable | Run `sudo systemctl start docker`, then retry the Compose command. |
| Port 3000 or 5173 is already in use | Stop the earlier `pnpm dev` session with **Ctrl+C** in its terminal. |
| PostgreSQL port is already in use or the database is unreachable | Check `sudo docker compose ps` and `sudo docker compose logs --tail=50 db`. Make sure the host port in `DATABASE_URL` matches `POSTGRES_PORT` in `.env`. |
| Compose starts but the browser cannot connect | Keep `pnpm dev` running, check its terminal output, and open the web app at `http://localhost:5173`. |
| Administrator already exists | Sign in with the existing account. `pnpm db:admin` creates the first administrator once per facility. |
