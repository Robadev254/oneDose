import { randomBytes } from "node:crypto";
import { BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Database } from "../../common/database.js";
import { recordIdentityAudit } from "./audit.js";
import { digestToken, enforceIdentityLimit, IdentityRate } from "./identity-rate.js";
import { hashPassword, verifyPassword } from "./password.js";
import { RecoveryMailer } from "./recovery-mailer.js";

interface RecoveryAccount {
  id: string;
  facilityId: string;
  email: string;
}

const recoverable = "u.status='active' AND u.deleted_at IS NULL AND r.code<>'patient'";
const invalidLink = () => new BadRequestException("This reset link is invalid or has expired. Request a new link.");

@Injectable()
export class PasswordRecoveryService {
  constructor(private readonly db: Database, private readonly rate: IdentityRate, private readonly mailer: RecoveryMailer) {}

  async request(email: string, client: string): Promise<void> {
    enforceIdentityLimit(await this.rate.allow("reset-link-client", client, 10, 3600));
    if (!this.mailer.configured) throw new ServiceUnavailableException("Password reset email is unavailable.");
    if (!await this.rate.allow("reset-link-cooldown", email, 1, 60)
        || !await this.rate.allow("reset-link-address", email, 3, 3600)) return;
    if (!this.mailer.enqueue(() => this.issueAndSend(email))) {
      throw new ServiceUnavailableException("Password reset email is busy.");
    }
  }

  private async issueAndSend(email: string) {
    const token = randomBytes(32).toString("base64url");
    const account = await this.db.transaction(async (tx) => {
      const { rows: [account] } = await tx.query<RecoveryAccount>(`
        SELECT u.user_id AS id,u.facility_id AS "facilityId",u.recovery_email::text AS email
        FROM app_user u JOIN role r USING (role_id)
        WHERE u.recovery_email=$1 AND ${recoverable} FOR UPDATE OF u
      `, [email]);
      if (!account) return null;
      await tx.query("DELETE FROM identity_password_reset WHERE expires_at<=now()");
      await tx.query(`
        INSERT INTO identity_password_reset (token_hash,facility_id,user_id,expires_at)
        VALUES ($1,$2,$3,now()+interval '30 minutes')
      `, [digestToken(token), account.facilityId, account.id]);
      return account;
    });
    if (!account) return;
    try {
      await this.mailer.sendReset(account.email, token);
    } catch (error) {
      await this.db.query("DELETE FROM identity_password_reset WHERE token_hash=$1", [digestToken(token)]);
      throw error;
    }
  }

  async reset(token: string, replacement: string, client: string): Promise<void> {
    enforceIdentityLimit(await this.rate.allow("reset-password-client", client, 10, 60));
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalidLink();
    const digest = digestToken(token);
    const email = await this.db.transaction(async (tx) => {
      const { rows: [account] } = await tx.query<RecoveryAccount & { username: string; passwordHash: string }>(`
        SELECT u.user_id AS id,u.facility_id AS "facilityId",u.recovery_email::text AS email,
          lower(u.username::text) AS username,u.password_hash AS "passwordHash"
        FROM identity_password_reset t
        JOIN app_user u USING (facility_id,user_id) JOIN role r USING (role_id)
        WHERE t.token_hash=$1 AND t.expires_at>now() AND u.recovery_email IS NOT NULL AND ${recoverable}
        FOR UPDATE OF u
      `, [digest]);
      if (!account) throw invalidLink();
      const { rowCount } = await tx.query(
        "DELETE FROM identity_password_reset WHERE token_hash=$1 AND expires_at>clock_timestamp()", [digest],
      );
      if (rowCount !== 1) throw invalidLink();
      if (await verifyPassword(replacement, account.passwordHash)) throw new BadRequestException("Choose a different password.");
      const passwordHash = await hashPassword(replacement);
      await tx.query(`
        UPDATE app_user SET password_hash=$1,must_change_password=false,password_reset_required=false,updated_at=now()
        WHERE facility_id=$2 AND user_id=$3
      `, [passwordHash, account.facilityId, account.id]);
      await tx.query("DELETE FROM identity_password_reset WHERE facility_id=$1 AND user_id=$2", [account.facilityId, account.id]);
      await tx.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", [account.facilityId, account.id]);
      await tx.query("DELETE FROM identity_login_attempt WHERE username=$1", [account.username]);
      await recordIdentityAudit(tx, {
        facilityId: account.facilityId, actorId: account.id, action: "auth.password_reset", entity: "app_user", entityId: account.id,
      });
      return account.email;
    });
    this.mailer.enqueue(() => this.mailer.sendConfirmation(email));
  }
}
