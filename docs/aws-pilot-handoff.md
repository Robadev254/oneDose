# OneDose AWS pilot handoff

**20 December 2026.** OneDose Pilot Facility is running in AWS Stockholm (`eu-north-1`). Staff access is private through AWS Systems Manager Session Manager. Use fictional records while the pilot is being evaluated.

## What is running

| Component | Pilot setup |
| --- | --- |
| Network | `oneDose_pilot-vpc` with two public and two private subnets across two Availability Zones. The web and database use separate security groups. |
| Web and API | `onedose-pilot-web`, a `t3.small` EC2 instance. Caddy serves the built staff frontend and proxies requests to the `onedose-api` systemd service. The pilot web listener binds to loopback on port `8443`. |
| Database | `onedose-pilot-db`, a private Single-AZ RDS PostgreSQL 18 instance on `db.t4g.micro`. Storage encryption, automated backups, and deletion protection were enabled during setup. |
| Release | Git commit `ec07c23265e9a4dbe474d69311aa33f2805d8587`, built on EC2 with Node.js `24.24.0` and pnpm `11.25.0`. The deployment lives under `/opt/onedose/current`. |
| Database access | All 18 migrations were applied. `onedose_owner` handles migrations, and `onedose_api` is the restricted runtime login. The connection uses verified TLS. |
| Facility | **OneDose Pilot Facility**, code `PILOT`, with Reception, Outpatient, General ward, Laboratory, Radiology, Pharmacy, Billing, and Stores departments. |

## What we verified

- The private frontend returned HTTP `200`, and `/api/v1/ready` returned `{"status":"ready","database":"ready"}` through the laptop tunnel with the pilot certificate.
- The `admin` account opened the pilot facility. A fictional patient was registered and checked into the Outpatient queue.
- The pilot staff setup reported 12 successful account creations. Individual staff sign-ins and the remaining department workflows still need a walkthrough.

| Role | Pilot usernames |
| --- | --- |
| Receptionist | `pilot_reception` |
| Nurse | `pilot_nurse_1`, `pilot_nurse_2` |
| Doctor | `pilot_doctor` |
| Lab technologist | `pilot_lab_1`, `pilot_lab_2` |
| Radiology | `pilot_radiology` |
| Pharmacist | `pilot_pharmacy` |
| Billing officer | `pilot_billing` |
| Store officer | `pilot_stores` |
| Facility manager | `pilot_manager` |
| Tech Services | `pilot_support` |

The account setup printed the location of the private credentials file on the laptop. Use the rows marked `created`. Each staff account requires a password change on first sign-in.

## Resume the pilot

For the next release and a department-by-department walkthrough, see [Test OneDose on the existing AWS pilot](aws-pilot-test.md).

If the laptop tunnel is still open, visit [OneDose](https://localhost:8443/) in the browser that trusts the pilot certificate. If it is closed, use the AWS CLI on the laptop. Copy the EC2 instance ID from the **Stockholm → EC2 → Instances** console and substitute it in the command.

```bash
aws ssm start-session \
  --profile onedose-pilot \
  --region eu-north-1 \
  --target INSTANCE_ID \
  --document-name AWS-StartPortForwardingSession \
  --parameters '{"portNumber":["8443"],"localPortNumber":["8443"]}'
```

Leave the tunnel terminal open while using the app. If the login has expired, run `aws login --profile onedose-pilot --region eu-north-1` first. Closing the tunnel ends access from the laptop. EC2 and RDS continue to run and count toward AWS usage. [Session Manager port forwarding](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html#sessions-start-port-forwarding), [EC2 billing by instance state](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html#billing-instance-state), [RDS billing while stopped](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html).

## Next work

1. Sign in as the pilot staff and confirm their permissions. Use both lab accounts to verify a fictional result and both nurses to test a handoff. Walk through radiology, pharmacy, billing, inventory, and support with synthetic cases. Configure the pilot catalogues and wards needed for those tests.
2. Configure recovery email and verify delivery. Review staff access, backup recovery, and hosting approval before using patient records. The pilot uses one EC2 instance and a Single-AZ database.
3. When a domain is available, configure a public HTTPS staff hostname. Build the public-facing website separately for Amplify Hosting and link it to staff sign-in when that hostname is ready. [AWS deployment guide](aws-deployment.md).
