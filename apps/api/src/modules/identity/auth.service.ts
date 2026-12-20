import { randomBytes } from "node:crypto";
import { Injectable, UnauthorizedException, BadRequestException } from "@nestjs/common";
import { staffLoginFailureLimit } from "@onedose/shared";
import { Database } from "../../common/database.js";
import { hashPassword, normalizeUsername, verifyPassword } from "./password.js";
import type { SessionUser, UserStatus } from "./identity.types.js";
import { recordIdentityAudit } from "./audit.js";
import { digestToken, enforceIdentityLimit, IdentityRate } from "./identity-rate.js";

interface Account extends SessionUser {
  passwordHash: string;
  status: UserStatus;
  resetRequired: boolean;
}

const accountFields = `
  u.user_id AS id, u.username, r.code AS role, r.permissions,
  jsonb_build_object('id', f.facility_id, 'name', f.name, 'timezone', f.timezone) AS facility,
  u.must_change_password AS "mustChangePassword"`;
const accountJoins = "JOIN role r ON r.role_id = u.role_id JOIN facility f ON f.facility_id = u.facility_id";
const invalidLogin = () => new UnauthorizedException("Invalid username or password.");

@Injectable()
export class AuthService {
  private dummyHash?: Promise<string>;

  constructor(private readonly db: Database, private readonly rate: IdentityRate) {}

  async login(rawUsername: string, password: string, clientKey: string) {
    enforceIdentityLimit(await this.rate.allow("login-client", clientKey, 60, 60));

    const username = normalizeUsername(rawUsername);
    const outcome = await this.db.transaction(async (tx) => {
      const { rows: [account] } = await tx.query<Account>(`
        SELECT ${accountFields}, u.password_hash AS "passwordHash", u.status, u.password_reset_required AS "resetRequired"
        FROM app_user u ${accountJoins}
        WHERE u.username = $1 AND u.deleted_at IS NULL FOR UPDATE OF u
      `, [username]);
      if (!account) {
        this.dummyHash ??= hashPassword(randomBytes(32).toString("hex"));
        await verifyPassword(password, await this.dummyHash);
        return null;
      }

      const verified = await verifyPassword(password, account.passwordHash);
      const audit = { facilityId: account.facility.id, actorId: account.id, entity: "app_user" as const, entityId: account.id };
      const unauthenticatedAudit = { ...audit, actorId: null };
      if (account.status !== "active" || account.resetRequired || account.role === "patient") {
        await recordIdentityAudit(tx, { ...unauthenticatedAudit, action: "auth.login_failed" });
        return null;
      }
      if (!verified) {
        const { rows: [attempt] } = await tx.query<{ failure_count: number }>(`
          INSERT INTO identity_login_attempt (username,failure_count,window_started_at) VALUES ($1,1,now())
          ON CONFLICT (username) DO UPDATE SET failure_count=identity_login_attempt.failure_count+1
          RETURNING failure_count
        `, [username]);
        await recordIdentityAudit(tx, { ...unauthenticatedAudit, action: "auth.login_failed" });
        if (attempt!.failure_count >= staffLoginFailureLimit) {
          await tx.query("UPDATE app_user SET password_reset_required=true, updated_at=now() WHERE user_id=$1", [account.id]);
          await tx.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", [account.facility.id, account.id]);
          await recordIdentityAudit(tx, { ...unauthenticatedAudit, action: "auth.lock" });
        }
        return null;
      }

      await tx.query("DELETE FROM identity_login_attempt WHERE username = $1", [username]);
      await tx.query(
        "DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2 AND (expires_at<=now() OR last_seen_at<=now() - interval '30 minutes')",
        [account.facility.id, account.id],
      );
      const token = randomBytes(32).toString("base64url");
      await tx.query(`
        INSERT INTO identity_session (token_hash, facility_id, user_id, expires_at)
        VALUES ($1,$2,$3,now() + interval '8 hours')
      `, [digestToken(token), account.facility.id, account.id]);
      await recordIdentityAudit(tx, { ...audit, action: "auth.login" });
      const { id, role, permissions, facility, mustChangePassword } = account;
      return { token, user: { id, username: account.username, role, permissions, facility, mustChangePassword } satisfies SessionUser };
    });
    if (!outcome) throw invalidLogin();
    return outcome;
  }

  async session(token: string | undefined): Promise<SessionUser> {
    if (!token) throw new UnauthorizedException("Sign in to continue.");
    const { rows: [user] } = await this.db.query<SessionUser>(`
      WITH active_session AS (
        UPDATE identity_session SET last_seen_at = now() WHERE token_hash = $1
          AND expires_at > now() AND last_seen_at > now() - interval '30 minutes'
        RETURNING user_id, facility_id
      )
      SELECT ${accountFields} FROM active_session s
      JOIN app_user u ON u.facility_id = s.facility_id AND u.user_id = s.user_id
      ${accountJoins}
      WHERE u.status = 'active' AND u.deleted_at IS NULL AND NOT u.password_reset_required AND r.code <> 'patient'
    `, [digestToken(token)]);
    if (!user) throw new UnauthorizedException("Sign in to continue.");
    return user;
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    await this.db.transaction(async (tx) => {
      const { rows: [row] } = await tx.query<{user_id: string; facility_id: string}>(
        "DELETE FROM identity_session WHERE token_hash=$1 RETURNING facility_id,user_id",
        [digestToken(token)],
      );
      if (row) await recordIdentityAudit(tx, {
        facilityId: row.facility_id, actorId: row.user_id, action: "auth.logout", entity: "app_user", entityId: row.user_id,
      });
    });
  }

  async changePassword(user: SessionUser, current: string, replacement: string, token: string): Promise<void> {
    enforceIdentityLimit(await this.rate.allow("change-password", user.id, 5, 900));
    if (current === replacement) throw new BadRequestException("Choose a different password.");
    await this.db.transaction(async (tx) => {
      const { rows: [account] } = await tx.query<{password_hash: string}>(`
        SELECT password_hash FROM app_user WHERE facility_id=$1 AND user_id=$2 AND status='active' AND NOT password_reset_required FOR UPDATE
      `, [user.facility.id, user.id]);
      const { rowCount } = await tx.query(
        "SELECT 1 FROM identity_session WHERE token_hash=$1 AND user_id=$2 AND expires_at>now()",
        [digestToken(token), user.id],
      );
      if (!account || rowCount !== 1) throw new UnauthorizedException("Sign in to continue.");
      if (!(await verifyPassword(current, account.password_hash))) {
        throw new BadRequestException("The current password is incorrect.");
      }
      const hash = await hashPassword(replacement);
      await tx.query(
        "UPDATE app_user SET password_hash=$1,must_change_password=false,updated_at=now() WHERE user_id=$2",
        [hash, user.id],
      );
      await tx.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", [user.facility.id, user.id]);
      await tx.query("DELETE FROM identity_password_reset WHERE facility_id=$1 AND user_id=$2", [user.facility.id, user.id]);
      await tx.query("DELETE FROM identity_login_attempt WHERE username=$1", [user.username.toLowerCase()]);
      await recordIdentityAudit(tx, {
        facilityId: user.facility.id, actorId: user.id, action: "auth.password_changed", entity: "app_user", entityId: user.id,
      });
    });
  }
}
