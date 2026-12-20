import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashPassword, normalizeUsername } from "../src/modules/identity/password.ts";
import { normalizeRecoveryEmail } from "../src/modules/identity/recovery-email.ts";

async function readHidden(prompt) {
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const input = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  process.stderr.write(prompt);

  try {
    return await new Promise((resolve, reject) => {
      const cancel = () => reject(new Error("Administrator setup cancelled."));
      input.once("close", cancel);
      input.once("SIGINT", () => input.close());
      input.question("", (answer) => {
        input.off("close", cancel);
        resolve(answer);
      });
    });
  } finally {
    input.close();
    process.stderr.write("\n");
  }
}

export function getAdminIdentity() {
  const username = normalizeUsername(process.env.ONEDOSE_ADMIN_USERNAME ?? "admin");
  if (!username) {
    throw new Error("Use a username of 3 to 64 letters, digits, dots, underscores, at signs or hyphens, beginning with a letter or digit.");
  }
  const facilityCode = (process.env.ONEDOSE_ADMIN_FACILITY ?? "DEMO").trim();
  if (!facilityCode) throw new Error("Set ONEDOSE_ADMIN_FACILITY to a facility code.");
  return { username, facilityCode };
}

export function getAdminRecoveryEmail(required = false) {
  const raw = process.env.ONEDOSE_ADMIN_EMAIL;
  if (!raw && !required) return null;
  const email = normalizeRecoveryEmail(raw ?? "");
  if (!email) throw new Error("Set ONEDOSE_ADMIN_EMAIL to the administrator’s recovery email address.");
  return email;
}

export async function getAdminCredentials() {
  const { username, facilityCode } = getAdminIdentity();
  const recoveryEmail = getAdminRecoveryEmail();

  let password = process.env.ONEDOSE_ADMIN_PASSWORD;
  if (password === undefined) {
    if (!process.stdin.isTTY) {
      throw new Error("Use a terminal for password entry or set ONEDOSE_ADMIN_PASSWORD for noninteractive setup.");
    }
    password = await readHidden(`Choose a password for ${username} (${facilityCode}): `);
    if (password !== await readHidden("Confirm password: ")) {
      throw new Error("The passwords do not match.");
    }
  }
  if (password.length < 12 || password.length > 128) {
    throw new Error("Use a password of 12 to 128 characters.");
  }
  delete process.env.ONEDOSE_ADMIN_PASSWORD;

  return { username, facilityCode, passwordHash: await hashPassword(password), recoveryEmail };
}

export async function createAdmin(client, { username, facilityCode, passwordHash, recoveryEmail }) {
  const lookup = await client.query(
    `SELECT f.facility_id, r.role_id
     FROM facility f CROSS JOIN role r
     WHERE f.code = $1 AND r.code = 'admin'`,
    [facilityCode],
  );
  const target = lookup.rows[0];
  if (!target) throw new Error("Run pnpm db:seed or provision the target facility and administrator role.");

  const existing = await client.query(
    "SELECT 1 FROM app_user WHERE facility_id = $1 AND role_id = $2 LIMIT 1",
    [target.facility_id, target.role_id],
  );
  if (existing.rowCount) throw new Error("This facility already has an administrator.");

  const created = await client.query(
    `INSERT INTO app_user (facility_id, role_id, username, password_hash, must_change_password, recovery_email)
     VALUES ($1, $2, $3, $4, false, $5)
     ON CONFLICT (username) DO NOTHING
     RETURNING user_id`,
    [target.facility_id, target.role_id, username, passwordHash, recoveryEmail],
  );
  const account = created.rows[0];
  if (!account) throw new Error("That username is already in use.");

  await client.query(
    `INSERT INTO audit_log (facility_id, action, entity, entity_id, details)
     VALUES ($1, 'identity.admin_bootstrapped', 'app_user', $2, '{"source":"cli"}')`,
    [target.facility_id, account.user_id],
  );
}

export async function setAdminRecoveryEmail(client, { username, facilityCode, email }) {
  const { rows: [account] } = await client.query(`
    UPDATE app_user u SET recovery_email=$3,updated_at=now()
    FROM facility f, role r
    WHERE f.facility_id=u.facility_id AND r.role_id=u.role_id AND f.code=$1
      AND r.code='admin' AND u.username=$2 AND u.deleted_at IS NULL
    RETURNING u.user_id,u.facility_id
  `, [facilityCode, username, email]);
  if (!account) throw new Error("The administrator was not found in the selected facility.");
  const ids = [account.facility_id, account.user_id];
  await client.query("DELETE FROM identity_password_reset WHERE facility_id=$1 AND user_id=$2", ids);
  await client.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", ids);
  await client.query(`
    INSERT INTO audit_log (facility_id,action,entity,entity_id,details)
    VALUES ($1,'identity.admin_recovery_email_updated','app_user',$2,'{"source":"cli"}')
  `, ids);
}
