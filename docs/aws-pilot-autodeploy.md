# Automatically deploy OneDose to the AWS pilot

Pushes to `main` run the existing GitHub Actions build and test suite. Once the AWS connection is set up, a successful run sends the commit SHA to the Stockholm EC2 instance through Systems Manager. EC2 builds it in a new release directory, switches `/opt/onedose/current`, restarts the API, and verifies PostgreSQL readiness and the frontend over the existing private HTTPS listener. If the new release fails verification, the script restores the previous release.

The deployment skips superseded commits and serializes changes to the live release. Changes to migrations or runtime grants still build, then stop before activation so the owner can apply the database changes through the [pilot maintenance procedure](aws-pilot-test.md#2-deploy-the-release-that-contains-the-heartbeat). Completed release directories are kept for rollback.

## 1. Install the release script on EC2

Commit and push the automation files first. In the EC2 Session Manager shell, run the following once from a checkout that contains this guide. If you start with the currently deployed release, clone the repository into a separate directory as shown.

```bash
AUTODEPLOY_CHECKOUT=$(mktemp -d)
git clone https://github.com/Robadev254/oneDose.git "$AUTODEPLOY_CHECKOUT"
cd "$AUTODEPLOY_CHECKOUT"
getent passwd onedose-deploy >/dev/null ||
  sudo useradd --system --create-home --home-dir /var/lib/onedose-deploy \
    --shell /usr/sbin/nologin onedose-deploy
sudo install -o root -g root -m 0755 infra/scripts/deploy-aws-pilot.sh \
  /usr/local/sbin/onedose-deploy-pilot
```

The script uses the installed Node.js 24.24.0 binary and runs Git and pnpm as the separate `onedose-deploy` account. The root-owned script controls the release symlink and service restart.

Install the same pilot CA that you use on your laptop as `/etc/onedose/pilot-ca.crt` on EC2. To copy this public certificate through the terminal, run `base64 -w0 "$HOME/onedose-pilot-ca.crt"; printf '\n'` **on the laptop**. In the **EC2 shell**, run `read -r PILOT_CA_BASE64`, paste that single line, and press Enter. Then run:

```bash
printf '%s' "$PILOT_CA_BASE64" | base64 -d | sudo tee /etc/onedose/pilot-ca.crt >/dev/null
unset PILOT_CA_BASE64
curl -4 -fsS --cacert /etc/onedose/pilot-ca.crt https://localhost:8443/api/v1/ready
```

Expect `{"status":"ready","database":"ready"}`. The instance's SSM Agent must support environment interpolation for document parameters, which starts at version 3.3.2746.0. [SSM document parameter handling](https://docs.aws.amazon.com/systems-manager/latest/userguide/documents-schemas-features.html#documents-schema-features-parameter-security).

## 2. Connect GitHub Actions to AWS

Run the AWS commands from your **laptop**, in the OneDose repository, with the pilot CLI profile. Create the GitHub OIDC provider once per account. If the provider already exists, proceed to the CloudFormation command. [GitHub OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws).

```bash
aws iam create-open-id-connect-provider --profile onedose-pilot \
  --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com
```

Create the custom SSM command and its GitHub role. Use the instance ID for `onedose-pilot-web` in Stockholm. The role can invoke only this SSM document on that instance and read command results in the same Region. The trust policy defaults to this repository's immutable GitHub subject for `main`.

```bash
PILOT_INSTANCE_ID=REPLACE_WITH_PILOT_INSTANCE_ID
aws cloudformation deploy --profile onedose-pilot --region eu-north-1 \
  --stack-name onedose-pilot-autodeploy --template-file infra/aws/pilot-deploy.json \
  --capabilities CAPABILITY_IAM --parameter-overrides "PilotInstanceId=$PILOT_INSTANCE_ID"

aws cloudformation describe-stacks --profile onedose-pilot --region eu-north-1 \
  --stack-name onedose-pilot-autodeploy --query 'Stacks[0].Outputs' --output table
```

In GitHub, open **Settings → Secrets and variables → Actions → Variables** and add these repository variables:

| Variable | Value from the stack |
| --- | --- |
| `AWS_PILOT_DEPLOY_ROLE_ARN` | `DeployRoleArn` |
| `AWS_PILOT_INSTANCE_ID` | `PilotInstanceId` |

The next push to `main` starts **OneDose checks**. Watch the **Deploy AWS pilot** job after the build and tests. Its log includes the SSM command ID and the release SHA. Remove either repository variable to pause automated deployments while keeping CI builds enabled.
