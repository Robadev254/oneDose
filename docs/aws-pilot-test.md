# Test OneDose on the existing AWS pilot

Use the **OneDose Pilot Facility** (`PILOT`) in Stockholm (`eu-north-1`). The pilot runs the production configuration on EC2 with private RDS. Use fictional patient details and simulated transactions throughout this walkthrough. The [pilot handoff](aws-pilot-handoff.md) records the original setup and staff usernames.

## 1. Reopen the private connection

Run this on your laptop. The `onedose-pilot` AWS session had expired when it was checked.

```bash
aws login --profile onedose-pilot --region eu-north-1

PILOT_INSTANCE_ID=$(aws ec2 describe-instances \
  --profile onedose-pilot --region eu-north-1 \
  --filters Name=tag:Name,Values=onedose-pilot-web Name=instance-state-name,Values=running \
  --query 'Reservations[].Instances[].InstanceId' --output text)
printf '%s\n' "$PILOT_INSTANCE_ID"
```

If the lookup is empty, check **EC2 → Instances** in Stockholm and confirm that `onedose-pilot-web` is running. Check that `onedose-pilot-db` is **Available** in RDS. Use the ID of the single pilot instance for both sessions below.

```bash
aws ssm start-session \
  --profile onedose-pilot --region eu-north-1 \
  --target "$PILOT_INSTANCE_ID" \
  --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["8443"],"localPortNumber":["8443"]}'
```

Leave the tunnel terminal open. In another laptop terminal, check readiness using yesterday’s pilot certificate.

```bash
curl -4 -fsS --max-time 5 --cacert "$HOME/onedose-pilot-ca.crt" \
  https://localhost:8443/api/v1/ready
```

Expect `{"status":"ready","database":"ready"}`. Open [OneDose](https://localhost:8443/) in the browser that trusts the pilot certificate. Keep the browser on that exact HTTPS origin. [AWS Session Manager port forwarding](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html#sessions-start-port-forwarding).

## 2. Deploy the release that contains the heartbeat

For routine pushes, use the [automatic AWS pilot deployment](aws-pilot-autodeploy.md). Use the steps below when a release changes the database schema or database grants.

Yesterday’s recorded release is `ec07c23265e9a4dbe474d69311aa33f2805d8587` with migrations through `0018`. To test the heartbeat and delivery queue, review the local changes, commit them, and make that commit available through the repository the EC2 deployment can read. Use the resulting commit SHA. The laptop’s seed database and its temporary `demo-*` logins are separate from the AWS pilot.

1. In **RDS → Databases → onedose-pilot-db**, take a manual snapshot before the update. Wait for **Available**. Arrange a short window because a snapshot on this Single-AZ instance can briefly suspend I/O. [RDS snapshot documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_CreateSnapshot.html).
2. Open a **separate** EC2 Session Manager shell. Run `aws ssm start-session --profile onedose-pilot --region eu-north-1 --target "$PILOT_INSTANCE_ID"` from a laptop shell where the variable is set, or use **EC2 → Connect → Session Manager**. Keep the port-forwarding session open.
3. On EC2, check `ls -ld /opt/onedose/current` and `sudo systemctl show onedose-api -p WorkingDirectory -p ExecStart`. Record the current release path. Using the existing deployment account and repository access, fetch the reviewed SHA into a separate release directory under `/opt/onedose/releases`. If the existing release is a Git checkout with an `origin`, run the following with your reviewed commit SHA. Otherwise, obtain the repository URL through the existing deployment setup.

   ```bash
   RELEASE_SHA=REPLACE_WITH_REVIEWED_COMMIT_SHA
   RELEASE_DIR="/opt/onedose/releases/$RELEASE_SHA"
   REPO_URL=$(git -C /opt/onedose/current remote get-url origin)
   git clone --no-checkout "$REPO_URL" "$RELEASE_DIR"
   cd "$RELEASE_DIR"
   git checkout --detach "$RELEASE_SHA"
   git rev-parse HEAD
   ```

   From that release directory, use Node.js 24 and pnpm 11.25.0 to run:

   ```bash
   pnpm install --frozen-lockfile --ignore-scripts
   pnpm typecheck
   pnpm build
   pnpm security:check --ci --require-git
   ```

4. In the EC2 maintenance shell, use the existing `onedose_owner` access to the **pilot** RDS database. Set `NODE_ENV=production` and load the owner connection URL securely as `MIGRATION_DATABASE_URL`. The URL and the protected libpq service below must point to the same pilot database with `sslmode=verify-full` and the existing RDS CA. Use the service name configured on the host if it differs from `onedose-owner`.

   ```bash
   export NODE_ENV=production
   psql -X 'service=onedose-owner' -v ON_ERROR_STOP=1 \
     -c 'SELECT current_database(), current_user;'
   pnpm db:migrate
   psql -X 'service=onedose-owner' -v ON_ERROR_STOP=1 \
     -v runtime_role=onedose_api -f infra/postgres/runtime-grants.sql
   ```

   Check that the target database and owner match yesterday’s configuration before running the migration. Expect `0019_demo_workspaces.sql` to be applied. Reapplying grants gives the restricted runtime role access to the delivery queue. Preserve the service’s existing registration key, TLS settings, and runtime login. [RDS PostgreSQL TLS settings](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/PostgreSQL.Concepts.General.SSL.html).
5. If `/opt/onedose/current` is a symlink, switch it to the newly verified release directory. These commands stop before switching if `current` is a regular directory. In that case, confirm the pilot’s on-host release layout first. Keep the previous release directory and ensure both services can read their new builds.

   ```bash
   test -L /opt/onedose/current && test -f "$RELEASE_DIR/apps/api/dist/main.js" && \
     test -f "$RELEASE_DIR/apps/web/dist/index.html" && \
     readlink -f /opt/onedose/current && \
     sudo ln -s "$RELEASE_DIR" "/opt/onedose/current-$RELEASE_SHA" && \
     sudo mv -T "/opt/onedose/current-$RELEASE_SHA" /opt/onedose/current && \
     sudo systemctl restart onedose-api
   ```

   If Caddy uses a version-specific document root, update and validate that root before reloading Caddy. Repeat the laptop readiness check, then reload the browser and sign in. If readiness fails, start with `sudo journalctl -u onedose-api -n 60 --no-pager` on EC2 and check the migration, runtime grants and service paths. [OneDose production runbook](production-runbook.md).

## 3. Walk through the pilot

Use yesterday’s private password file and the pilot usernames in the handoff. Accounts created yesterday require a password change at first sign-in if it is still pending. Use two browser profiles for tests that need two staff sessions.

| Test | What to do | What to check |
| --- | --- | --- |
| Support heartbeat | With `pilot_reception`, report **PILOT TEST — label printer offline**. With `pilot_support`, open the Support badge and claim the ticket. Return it to the queue to test the second state change. | Unclaimed tickets have a red status badge. The first unclaimed ticket in the list pulses its **Assigned to** field and status badge in turn. An unclaimed ticket's detail shows the same pulse. Claiming the ticket clears its alert. |
| Reduced motion | Enable reduced motion in your device’s accessibility settings with a ticket waiting for someone to claim it. | The ticket keeps its red status badge and **Unclaimed** label. |
| Front desk and clinical | Register a fictional patient or reuse yesterday’s fictional patient. Book or check in as `pilot_reception`, record vitals as `pilot_nurse_1`, and sign a consultation as `pilot_doctor`. | Queue and chart show the correct patient and visit. Signed records appear in history. |
| Laboratory and radiology | Sign test orders from the chart. Receive and enter a specimen result as `pilot_lab_1`, verify as `pilot_lab_2`, and schedule and report imaging as `pilot_radiology`. | Verification uses a second account. The doctor can review released results. |
| Pharmacy and billing | Review and dispense a fictional prescription as `pilot_pharmacy`, then issue a test invoice and record a simulated cash payment as `pilot_billing`. | Stock, dispense history, receipt and invoice balance reflect the test transaction. |
| Ward, tasks and inventory | Request and reserve a bed, admit the fictional patient and hand off between the two nurses. Create a care task. Raise a purchase order as `pilot_stores` and approve it as `pilot_manager`. | Ward occupancy, task status, approval and receipt history update in the relevant queues. |
| Notifications and reports | Open **Notifications** as `admin` or `pilot_manager`. Review **Reports** after completing transactions. | The delivery view loads and filters. It may be empty on this pilot. Reports reflect activity for the selected dates. |

Some department checks require a test catalogue, price, supplier, stock lot, ward or bed. Provision what is missing for `PILOT` through the existing application and facility provisioning process. The bulk workflow seed runs only against a local development or test database. The Patient Portal preview uses local-only fictional data, and external notification delivery remains outside this pilot walkthrough.
