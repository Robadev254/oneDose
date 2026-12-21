# OneDose

OneDose is a hospital management system for small and mid-sized Kenyan facilities. Staff work in a shared, facility-scoped patient record from registration and check-in through consultation, diagnostics, dispensing, billing, and inpatient care. Each workspace follows the staff member’s role. The dashboard shows activity from the signed-in facility, including arrivals, appointments, queues, bed occupancy, and collections where the role permits access.

OneDose currently supports local development and workflow training with fictional records, including a Patient Portal preview for administrators. Live patient accounts, electronic medication administration records, insurer claims, and external payment and diagnostic integrations remain planned. See the [department phase review](docs/phase-review.md) for the current scope and remaining work.

## Run OneDose locally

You need Node.js 24.15 or later within the 24 series, pnpm 11.25.0, and Docker with Compose v2. Run the commands from the repository root. Use `sudo docker compose` if your account requires it to access Docker.

### Existing installation

```bash
nvm use &&
  pnpm setup:registration-key &&
  docker compose up -d --wait &&
  pnpm db:migrate &&
  pnpm dev
```

Keep the terminal running and open [OneDose](http://127.0.0.1:5173/). Sign in with your existing staff account. If OneDose is already running, open the page directly. When Docker is already running and migrations are current, use `nvm use && pnpm dev` in a new terminal. Press **Ctrl+C** in the development terminal to stop the web app and API. Use `docker compose stop` to stop the supporting services while retaining their volumes.

### First-time setup

With nvm installed, select the Node version in `.nvmrc` and install the pinned pnpm version.

```bash
nvm install
nvm use
npm install --global pnpm@11.25.0
```

For a new, empty local database, run:

```bash
pnpm install --frozen-lockfile --ignore-scripts &&
  pnpm setup:env &&
  docker compose up -d --wait &&
  pnpm db:migrate &&
  pnpm db:seed:workflows &&
  pnpm db:admin &&
  pnpm dev
```

`pnpm setup:env` creates a private `.env` with local credentials and a registration encryption key. It preserves an existing file. `pnpm db:admin` prompts for a password and creates the first administrator, `admin`, in **OneDose Demo Facility**. After signing in, use **Administration → Users** to create staff accounts for the departments you want to try.

The [local setup guide](docs/local-setup.md) covers port conflicts, password recovery with Mailpit, and startup troubleshooting.

| Local endpoint | Use |
| --- | --- |
| [Web app](http://127.0.0.1:5173/) | Staff sign-in and department workspaces |
| [Swagger UI](http://127.0.0.1:3000/api/docs) | Browse the development API |
| [API health](http://127.0.0.1:3000/api/v1/health) | Check whether the API is responding |
| [API readiness](http://127.0.0.1:3000/api/v1/ready) | Check the PostgreSQL connection and schema readiness |

## Explore the demo workflows

For an existing local database, run `pnpm db:seed:workflows` after applying migrations. It adds seven fictional patient cases and preserves their progress on later runs. Search for `DEMO-CASE` in Patient Directory. For same-day bookings and queues, select the date when the cases were seeded.

| Workspace | What to try |
| --- | --- |
| Registration and appointments | Open the booking for `DEMO-CASE-01` or find the temporary arrival `DEMO-CASE-06` in the queue. Start a booking or walk-in check-in from an active patient profile. |
| Nursing and Clinical EHR | Review the recorded vitals and signed notes for `DEMO-CASE-02` through `DEMO-CASE-05`. |
| Laboratory | Preview the label and receive specimen `DEMO-SP-02`. A second lab account can independently verify the result after entry. |
| Radiology | Schedule the signed imaging order for `DEMO-CASE-03`. |
| Pharmacy | Review the signed training prescription for `DEMO-CASE-04` and check the available lots. |
| Billing and reports | Open `DEMO-INV-04` to review the consultation charge and cash receipt. Use **Reports** for period totals and CSV exports. |
| Inpatient and tasks | Reserve a bed for `DEMO-CASE-05`. Open the stay for `DEMO-CASE-07` to see completed care task history and create a new task. |
| Inventory | Record a goods receipt against approved order `DEMO-PO-01` or view the receipt on `DEMO-PO-02`. |
| Tech Services | Open the pulsing support indicator, then claim and resolve **Training label printer offline**. The pulse stops when your queue has no unresolved tickets. |
| Notifications | Filter the simulated deliveries by status. |
| Patient Portal preview | Sign in as the demo administrator to view a fictional patient's appointments, released result, invoice and account. The preview displays a fixed training snapshot. |

Use `pnpm db:seed` for the base demo catalogue and reference records. The workflow seed includes those records.

## Repository structure

| Path | Contents |
| --- | --- |
| [`apps/web`](apps/web) | React and Vite staff workspaces and PWA shell |
| [`apps/api`](apps/api) | NestJS API, PostgreSQL migrations, seed data, and HTTP tests |
| [`packages/shared`](packages/shared) | Shared roles, module catalogue, and facility defaults |
| [`infra`](infra) | Configuration scripts, PostgreSQL runtime grants, and the Caddyfile |
| [`docs`](docs) | Product, workflow, architecture, and operations guides |
| [`docs1/files`](docs1/files) | Original project specifications and design assets |

Docker Compose starts PostgreSQL, Redis, and S3-compatible storage for local development. Start Mailpit with the `local-mail` profile when testing password recovery.

## Development checks

```bash
pnpm typecheck
pnpm build
pnpm security:check
```

Use the relevant HTTP suite for changes to a department, for example `pnpm test:diagnostics` or `pnpm test:inventory`. The scripts in [`package.json`](package.json) list the available suites. Local runs use PostgreSQL server binaries to create disposable test databases. For schema changes, add a new numbered SQL migration alongside the existing files in [`apps/api/migrations`](apps/api/migrations).

## Project documentation

- [Documentation index](docs/README.md)
- [System design](docs/1dose-system-design.md) and [interactive screen atlas](docs/1dose-workspaces.html)
- [Implementation plan](docs/implementation-plan.md) and [security review](docs/security-review.md)
- [AWS deployment guide](docs/aws-deployment.md) for the staff app, private database, recovery email, and an Amplify-hosted public site
- [Production runbook](docs/production-runbook.md) for facility provisioning, database privileges, HTTPS, and release checks
