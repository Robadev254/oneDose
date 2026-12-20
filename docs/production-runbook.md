# OneDose production runbook

Use a dedicated host and database for deployment. Local Compose and `pnpm dev` support development and synthetic data. The production profile serves the built web app and the API at one HTTPS origin.

## 1. Prepare the database

Create a dedicated PostgreSQL database owned by a migration login. Create a distinct `onedose_api` login with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`. Use the PostgreSQL administrator's credential mechanism to assign its password privately. Grant the runtime login CONNECT to the OneDose database, and ensure it cannot create schemas or objects in `public`. The runtime login must have no membership in the schema-owner role.

Set `NODE_ENV=production` and inject `MIGRATION_DATABASE_URL` only into the maintenance shell or job. For a remote database, use `sslmode=verify-full`. From the repository root, apply migrations and grant runtime permissions as the schema owner.

```bash
pnpm db:migrate
psql -X --dbname=onedose_prod --username=onedose_owner \
  --set=runtime_role=onedose_api --file=infra/postgres/runtime-grants.sql
```

Add host, port and PostgreSQL authentication settings for your instance. Use a PostgreSQL service configuration or password prompt to keep credentials out of command arguments. Reapply the grants after migration `0018_staff_password_recovery.sql` so the runtime can use the recovery and rate-limit tables. The grants include a column-level grant on certain reference tables because PostgreSQL requires an update privilege for row locks. [PostgreSQL SELECT permissions](https://www.postgresql.org/docs/16/sql-select.html).

Provision production facility and role records from approved data under the migration account before running `pnpm db:admin` with the intended facility code. The synthetic seed is restricted to local development and test. Store database backups and the registration encryption key separately and test restoration together.

Confirm each staff member’s recovery address with them before entering it in **Administration → Users**. For a bootstrap administrator, supply the verified address as `ONEDOSE_ADMIN_EMAIL` with `pnpm db:admin`, or set it on an existing administrator with `pnpm db:admin-email` from the maintenance shell. Use `ONEDOSE_ADMIN_USERNAME` and `ONEDOSE_ADMIN_FACILITY` to identify a non-default administrator. Test delivery and reset on a facility test account before enabling staff access.

Provision the approved self-pay payer and service catalogue before opening Billing to staff. Assign a billing officer to cashier duties and a distinct administrator to credit review. Confirm the service rates and reconciled cash shift with facility finance staff.

Provision the facility’s approved lab analytes and diagnostic services before enabling worklists. Assign separate Lab accounts for result entry and independent verification. Confirm local specimen labels, Radiology signing privileges, critical-result communication and follow-up coverage with the facility. In-app critical flags appear in the doctor inbox. The facility supplies its escalation and communication procedures.

Assign the **Tech Services** role to support operators for each facility. Provide an external phone or help-desk channel that remains available during an application outage. For server failures, search the API service logs for the exact error reference shown in the app. The log line pairs the reference with the HTTP status.

Provision approved wards, beds and nursing accounts before enabling inpatient workflows. Check the physical inventory against the ward board. Review any legacy stays that need custody assignment and confirm named transfer, discharge and bed turnover procedures with ward staff.

## 2. Build and configure the API

Run the build on the intended release revision.

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm security:check --ci --require-git
```

Run `pnpm --filter @onedose/api start` under a dedicated OS service account with the environment below. Keep its credential file or secret injection restricted to that account. Set the values in your secret manager or process environment and leave the migration URL unset for the API.

| Variable | Production configuration |
| --- | --- |
| `NODE_ENV` | `production` |
| `WEB_URL` | The public HTTPS origin, such as `https://onedose.example.test`, without a path |
| `API_PORT` | Loopback API port, default `3000` |
| `API_RATE_LIMIT_PER_MINUTE` | Per-client process limit, default `600`. Set after measuring pilot traffic. |
| `DATABASE_URL` | The restricted runtime login. Remote PostgreSQL requires `sslmode=verify-full` and may require a trusted `sslrootcert`. |
| `REGISTRATION_DATA_KEY` | The existing 32-byte hex registration key for this database. Preserve it when deploying an upgrade. |
| `SMTP_URL` | The approved SMTP server connection URL for reset email. The API requires TLS in production. Inject credentials through the same secret mechanism as database credentials. |
| `MAIL_FROM` | The address authorized by the SMTP provider to send OneDose recovery messages. |
| `NODE_DEBUG` | Leave unset |

The API checks these settings at startup and requires the migrated schema, a restricted database login, and the configured HTTPS host on requests. Nest's production profile omits Swagger. Run the process under a supervisor with controlled log access and no request-body capture.

## 3. Serve the webapp over HTTPS

Install Caddy on the same host and use [the checked-in Caddyfile](../infra/Caddyfile) as its configuration. Set `ONEDOSE_HOST` to the actual DNS hostname, `ONEDOSE_WEB_ROOT` to the readable absolute path of `apps/web/dist` in the deployment, and `ONEDOSE_API_PORT` to the API port when it differs from 3000. Give Caddy certificate storage and allow the ports needed for its HTTPS and certificate workflow. Bind PostgreSQL, Redis, the object store and the API to private interfaces as appropriate; expose the web edge. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https), [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).

```bash
caddy validate --config infra/Caddyfile --adapter caddyfile
```

Load the validated configuration under your service supervisor. The supplied topology expects Caddy to be the direct public proxy. If another proxy is introduced, verify that client IP and scheme forwarding continue to come from trusted infrastructure. Use HTTPS externally and verify that HTTP redirects to HTTPS. Check the certificate chain, HSTS, CSP, `/api/v1/ready`, and a staff sign-in in the deployed browser. Verify that `/api/docs` is unavailable.

## 4. Release and operating checks

- Review secret-scan results from a full, trusted Git clone and revoke any confirmed leaked credential. Save the exact tested migration revision.
- Use a shared edge limiter for multiple replicas or workers. Monitor rate-limit responses and adjust thresholds for known facility traffic patterns.
- Staff authentication limits sign-in to 60 requests per client per minute and requires a reset after three consecutive failures per account. Recovery limits each client to 10 link requests per hour and 10 reset submissions per minute. Each address can receive at most three links per hour with a one-minute cooldown. Signed-in password changes allow five submissions per account per 15 minutes. Review SMTP delivery failures in API logs and confirm recovery email can be delivered before staff onboarding.
- Verify backups, restores, and access/audit reviews before onboarding real records. Review facility isolation with separate test accounts.
- Keep external paid integrations disabled until the owner approves the provider, monthly amount, currency, and billing account. Configure a provider quota or enforceable application counter when available, plus alerts with a named responder. Test rejection at the limit in a sandbox.
- Keep object-store access private. Introduce a quarantined, authorized upload and retrieval workflow before serving any uploaded document. [OWASP file upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html).
