# Deploy OneDose on AWS

Start with a hosted pilot using fictional records. Put the existing staff frontend and NestJS API on one EC2 instance behind Caddy, and host PostgreSQL in private Amazon RDS. This matches the application's HTTPS and session design and gives the pilot a single staff URL. One EC2 instance is a single point of failure. Agree on acceptable downtime before using this architecture for live hospital work.

## Choose where each application runs

| Option | Fit for OneDose |
| --- | --- |
| **EC2, Caddy and private RDS** | Recommended for the initial staff pilot. Caddy serves the existing React build and sends `/api/*` to NestJS on loopback. Staff authentication works on one HTTPS origin. The team operates and patches the EC2 host. |
| **Amplify Hosting for a public website** | Use this when building the public front. Host the public pages at `www.example.com` and link **Staff sign in** to `app.example.com`. The public site needs no database credentials, staff cookies, or clinical API access. |
| **Amplify Hosting for the staff frontend** | Can host the Vite build. A separate API origin requires release work on credentialed requests, API host checks, CORS, and browser verification. Amplify's rewrite feature is also an option to evaluate in staging if it can preserve the application’s session, request and cache requirements. |
| **ECS Fargate and an Application Load Balancer** | Consider when the hospital needs redundant app instances, rolling releases, or less host maintenance. Containerize the serving stack, keep one staff origin, test trusted proxy handling, and move rate limiting to a shared edge or shared store before scaling. |

OneDose already has a staff frontend in [apps/web](../apps/web). A public website can ship independently. A patient portal needs verified account linkage, consent and release rules before it can show patient data. [Amplify Hosting monorepo settings](https://docs.aws.amazon.com/amplify/hosting/userguide/monorepo-configuration.html), [Amplify rewrite examples](https://docs.aws.amazon.com/amplify/hosting/userguide/redirect-rewrite-examples.html), [Application Load Balancer target groups](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html).

```mermaid
flowchart LR
    Visitor["Public visitor"] --> Website["www.example.com · Amplify Hosting"]
    Website -->|Staff sign in link| Caddy["app.example.com · Caddy on EC2"]
    Staff["Hospital staff"] -->|HTTPS| Caddy
    Caddy -->|Static pages| Web["React staff frontend"]
    Caddy -->|/api on loopback| API["NestJS API"]
    API -->|Verified TLS| DB[("Private RDS PostgreSQL")]
    API -->|Recovery email| SES["Amazon SES"]
    Operator["Deployment operator"] -->|Session Manager| Caddy
```

## 1. Prepare the account, domain and budget

- Choose the AWS account, the domain you control, the staging and production hostnames, and an approved AWS Region. Example hostnames in this guide use `example.com`. Before moving real records, ask the hospital's data protection lead to approve the locations and handling of databases, backups, logs and recovery email. Obtain a documented decision on cross-border processing when applicable. Use fictional records while that review is open. [Kenya ODPC health-data guidance](https://www.odpc.go.ke/wp-content/uploads/2024/02/ODPC-Guidance-Note-on-Processing-of-Health-Data.pdf), [Kenya ODPC cross-border transfer guidance](https://odpc.go.ke/wp-content/uploads/2026/09/ODPC-%E2%80%93-Guidance-Notes-for-Cross-border-Data-Transfers.pdf).
- Estimate EC2, EBS storage, the public IPv4 address, RDS storage and backups, DNS, logs and email in the selected Region. Include Amplify build minutes and traffic if hosting the public site. Create actual and forecast AWS Budget alerts and assign someone to respond. Budget alerts provide notification. [AWS Pricing Calculator](https://calculator.aws/), [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html).
- Use named operator identities with MFA and separate deployment privileges. Keep AWS credentials in the AWS identity system. Use an EC2 instance role for Session Manager and any explicitly authorized service calls. [AWS guidance on Session Manager](https://docs.aws.amazon.com/prescriptive-guidance/latest/aws-startup-security-baseline/wkld-06.html).

## 2. Create the network and servers

1. In **VPC**, create a VPC with DNS resolution and hostnames enabled. Create a public subnet for EC2 with a route to an internet gateway. Create two private database subnets in different Availability Zones and put them in an RDS DB subnet group. [RDS VPC setup](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_VPC.WorkingWithRDSInstanceinaVPC.html).
2. Create a web security group that allows inbound TCP 80 and 443 for Caddy. Create a database security group that allows TCP 5432 only from the web security group. Keep SSH, the NestJS port and the database port closed to the internet. If you restrict outbound rules, allow the web host to reach PostgreSQL, its approved package and certificate services, Systems Manager, and the SES SMTP port. [RDS access scenarios](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_CommonTasks.Connect.ScenariosForAccess.html).
3. Launch an Ubuntu LTS EC2 instance with encrypted EBS, IMDSv2 required, and a supported SSM Agent. Attach an instance profile with `AmazonSSMManagedInstanceCore` and verify an operator can connect in **EC2 → Instances → Connect → Session Manager**. Associate an Elastic IP. In your DNS provider, create an `A` record for the staff hostname pointing at that IP. [Connect with Session Manager](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/connect-with-systems-manager-session-manager.html), [Associate an Elastic IP](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/working-with-eips.html), [Route 53 record for EC2](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-to-ec2-instance.html).
4. In **RDS → Create database**, use PostgreSQL 16 to match the project's current development database. Select your VPC, private subnet group and database security group. Set **Public access** to **No**. Enable storage encryption, automated backups and deletion protection. A Single-AZ instance can serve a synthetic pilot. Set production availability and backup retention from the hospital's recovery requirements. [Create an RDS DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateDBInstance.html), [RDS backups](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.html).

## 3. Build and prepare the database

On EC2, install Git, the `psql` client, Caddy, and Node.js 24.15 or later in the 24 series. The examples assume the Node binary is `/usr/local/bin/node`. Install pnpm 11.25.0 for the deployment user. Fetch a reviewed release commit using read-only repository access and build it in `/opt/onedose/releases/<release-id>`. For the first release, create `/opt/onedose/current` as a symlink to that directory. Give the API service account read access to the built API and its dependencies. Give Caddy read access to the built frontend and traversal access to its parent directories. [Node.js releases and signed downloads](https://nodejs.org/en/download), [Caddy installation](https://caddyserver.com/docs/install).

From the release root, run:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm build
pnpm security:check --ci --require-git
```

Download the appropriate [RDS CA bundle](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html) to a path readable by the API and maintenance users, such as `/etc/onedose/rds-ca.pem`. Connect using the RDS DNS endpoint with `sslmode=verify-full` and that CA. Keep SSL enforcement enabled. [RDS PostgreSQL TLS settings](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html).

From an EC2 maintenance session, use `psql` with the RDS administrative login to create the application database and separate logins. Enter login passwords with `\password` at the interactive prompts. The RDS administrative login must be able to assign database ownership to `onedose_owner`. Keep that membership limited to the database provisioning administrator.

```sql
CREATE ROLE onedose_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE onedose_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
\password onedose_owner
\password onedose_api
GRANT onedose_owner TO CURRENT_USER;
CREATE DATABASE onedose_prod OWNER onedose_owner;
REVOKE CONNECT, TEMPORARY ON DATABASE onedose_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE onedose_prod TO onedose_api;
\connect onedose_prod onedose_owner
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```

In the maintenance shell, set `NODE_ENV=production` and inject the owner URL as `MIGRATION_DATABASE_URL`. Create a protected libpq service named `onedose-owner` with the same host, database, owner user, `sslmode=verify-full` and CA path. Use an interactive password prompt or an approved protected credential file for `psql`.

```bash
pnpm db:migrate
psql -X 'service=onedose-owner' -v ON_ERROR_STOP=1 \
  -v runtime_role=onedose_api -f infra/postgres/runtime-grants.sql
```

The first migration needs `pgcrypto`, `pg_trgm`, `citext` and `btree_gist`. Check the RDS parameter group's allowed extensions if the migration reports a permission issue. [RDS trusted PostgreSQL extensions](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.FeatureSupport.Extensions.html).

A fresh deployment also needs staff roles and facility data. The first statement in [development.sql](../apps/api/seeds/development.sql) contains the current base role definitions. Copy that statement only into a reviewed provisioning script and verify the role permissions against the [shared role catalogue](../packages/shared/src/index.ts) and the migration history. The migrations create the Tech Services role. Add the approved facility code, name, timezone, departments and catalogues under the owner login. After creating the facility, set `ONEDOSE_ADMIN_FACILITY` to its code and run `pnpm db:admin` from the maintenance shell. The administrator then assigns staff roles in the application. The sample patients, procurement cases and billing transactions belong to local training. For AWS staging, create fictional cases through the staff application after provisioning the staging facility. [Facility provisioning details](production-runbook.md#1-prepare-the-database).

## 4. Configure and start the API and staff frontend

Use Secrets Manager for recovery and controlled access to deployment secrets. For this single-host setup, systemd reads `/etc/onedose/api.env` when it starts the API. Install the file as root with mode `0600`. Keep the following values out of Git, Amplify and build logs. Preserve the registration key for any database that already contains encrypted identifiers. Keep the migration credentials in the maintenance workflow. [Secrets Manager permissions and retrieval](https://docs.aws.amazon.com/secretsmanager/latest/userguide/retrieving-secrets_cli.html).

| Setting | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `WEB_URL` | The staff origin, such as `https://app.example.com` |
| `API_PORT` | `3000`, bound by the API to loopback |
| `DATABASE_URL` | The URL for `onedose_api`, with the RDS DNS endpoint and `?sslmode=verify-full&sslrootcert=/etc/onedose/rds-ca.pem`. URL-encode credentials where required. |
| `REGISTRATION_DATA_KEY` | The database's 64-character hex key. For a new empty database, generate 32 random bytes and store their hex encoding through your approved secret procedure. |
| `SMTP_URL`, `MAIL_FROM` | SES SMTP credentials and the verified sender, configured in the next section. |

Create a dedicated `onedose` system user and group. Save the following as `/etc/systemd/system/onedose-api.service`. Adjust the Node executable if installed elsewhere.

```ini
[Unit]
Description=OneDose API
Wants=network-online.target
After=network-online.target

[Service]
User=onedose
Group=onedose
WorkingDirectory=/opt/onedose/current/apps/api
EnvironmentFile=/etc/onedose/api.env
ExecStart=/usr/local/bin/node /opt/onedose/current/apps/api/dist/main.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
UMask=0077

[Install]
WantedBy=multi-user.target
```

Copy [infra/Caddyfile](../infra/Caddyfile) to `/etc/caddy/Caddyfile`. Add a Caddy service drop-in with `sudo systemctl edit caddy`:

```ini
[Service]
Environment=ONEDOSE_HOST=app.example.com
Environment=ONEDOSE_WEB_ROOT=/opt/onedose/current/apps/web/dist
Environment=ONEDOSE_API_PORT=3000
```

Use the real hostname in the Caddy drop-in and API environment. After DNS resolves, validate the config and start the services. Caddy obtains and renews the certificate for the public domain and redirects HTTP to HTTPS. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https), [Caddy systemd configuration](https://caddyserver.com/docs/running).

```bash
sudo -u caddy env ONEDOSE_HOST=app.example.com \
  ONEDOSE_WEB_ROOT=/opt/onedose/current/apps/web/dist ONEDOSE_API_PORT=3000 \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now onedose-api
sudo systemctl enable caddy
sudo systemctl restart caddy
curl -fsS https://app.example.com/api/v1/ready
```

A successful readiness response is `{"status":"ready","database":"ready"}`. Check `journalctl -u onedose-api` for startup errors. The production API requires a migrated schema, a restricted database role, and the configured HTTPS host.

## 5. Set up recovery email

In **Amazon SES**, choose an approved Region and verify the sending domain. Publish the DNS records SES supplies for DKIM. Create SES SMTP credentials for that Region and request production access before sending to regular staff recipients. For staging in the SES sandbox, use verified test recipients. Add the verified sender to `MAIL_FROM` and construct `SMTP_URL` as `smtp://<encoded-user>:<encoded-password>@<regional-smtp-endpoint>:587`. The API requires STARTTLS on this connection in production. After updating the service environment, restart the API and verify an actual reset email using a test staff account. [SES domain setup](https://docs.aws.amazon.com/ses/latest/dg/getting-started-sending.html), [SES production access](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html), [SES SMTP and STARTTLS](https://docs.aws.amazon.com/ses/latest/dg/send-using-smtp-programmatically.html).

## 6. Add the public frontend with Amplify

When the public website is ready, create a separate **Amplify Hosting** app. Connect the repository and branch for that site, select its app root and publish directory, and add `www.example.com` under **Custom domains**. Follow the DNS verification steps shown by Amplify. Add a **Staff sign in** link to the Caddy-hosted staff URL. For public pages, publish the product information and contact details the team approves. Keep patient and internal support information inside the authenticated staff application. [Amplify Hosting custom domains](https://docs.aws.amazon.com/amplify/hosting/userguide/custom-domains.html), [Amplify Hosting monorepo settings](https://docs.aws.amazon.com/amplify/hosting/userguide/monorepo-configuration.html).

If the staff workspace moves to Amplify later, build the shared package and `@onedose/web` from the pnpm workspace root, publish `apps/web/dist`, and add an SPA fallback for browser routes while preserving asset URLs. Use custom staff and API subdomains under the same parent domain for a split-origin design. Separate the production API host check from the browser origin allowlist, pass only a public API origin into the frontend build, and use credentialed requests with explicit CORS for the staff origin. Preserve host-only secure session cookies, the mutation origin checks and the no-store settings. Verify external sign-in, password reset, direct navigation, rejected unapproved origins and protected responses in staging. [Amplify SPA rewrite examples](https://docs.aws.amazon.com/amplify/hosting/userguide/redirect-rewrite-examples.html), [Credentialed Fetch requests](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch).

## 7. Verify and operate the deployment

- Confirm HTTP redirects to HTTPS, the browser can open a direct staff route after refresh, and the API readiness endpoint returns ready. Confirm the database, NestJS, and Redis ports are unreachable from the public internet, and Swagger is unavailable in production.
- Use fictional records to test sign-in, session expiry, password recovery, role restrictions, facility isolation, and one operational workflow in each department you plan to release. AWS operator MFA protects cloud administration. OneDose staff MFA is still planned, so resolve the hospital's staff authentication requirements before live use.
- Alert on an unavailable HTTPS readiness endpoint, repeated API errors, low disk space, and RDS resource pressure. Restrict access and set retention for operational logs. Exclude session cookies, secrets and patient record contents from logging.
- Perform a point-in-time restore to an isolated RDS instance. Validate the runtime grants and decrypt a test identifier using the separately backed-up registration key. Record how long restoration and verification take. [RDS point-in-time restore](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html).
- Deploy each release by building and verifying a pinned revision, taking the agreed backup or snapshot, applying migrations through the owner account, and reapplying runtime grants. Update the release symlink and restart the API, then verify the new build. Keep the previous release. Only roll the application back across a schema change when the earlier code remains compatible or the recovery plan calls for a database restore.
- The current staff application uses PostgreSQL for runtime data and sessions. Add ElastiCache, an S3 document workflow, payment processing or patient access when their application features and operating requirements are defined. See the [production runbook](production-runbook.md) and [phase review](phase-review.md) for the remaining release checks and scope.
