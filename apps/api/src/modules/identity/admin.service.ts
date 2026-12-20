import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import { recordIdentityAudit } from "./audit.js";
import type { Facility, ManagedUser, SessionUser, UserStatus } from "./identity.types.js";
import { hashPassword } from "./password.js";

const pageSize = 25;
const userFields = `u.user_id AS id, u.username, r.code AS role, u.status, u.must_change_password AS "mustChangePassword",
  u.recovery_email::text AS "recoveryEmail", u.password_reset_required AS "passwordResetRequired"`;

function rethrowRecoveryConflict(error: unknown): never {
  if (typeof error === "object" && error !== null && "constraint" in error &&
      error.constraint === "app_user_recovery_email_unique") {
    throw new ConflictException("This recovery email cannot be used.");
  }
  throw error;
}

async function lockUser(tx: PoolClient, actor: SessionUser, target: string) {
  const { rows: [existing] } = await tx.query<ManagedUser & { deletedAt: Date | null }>(`
    SELECT ${userFields}, u.deleted_at AS "deletedAt" FROM app_user u JOIN role r USING (role_id)
    WHERE u.facility_id=$1 AND u.user_id=$2 FOR UPDATE OF u
  `, [actor.facility.id, target]);
  if (!existing) throw new NotFoundException("Staff account not found.");
  if (existing.id === actor.id || existing.role === "admin" || existing.role === "patient") {
    throw new ForbiddenException("This account cannot be changed in staff administration.");
  }
  return existing;
}

async function getRoleId(tx: PoolClient, role: string): Promise<string> {
  if (role === "admin" || role === "patient") throw new BadRequestException("Choose a staff role.");
  const { rows: [row] } = await tx.query<{role_id: string}>("SELECT role_id FROM role WHERE code = $1", [role]);
  if (!row) throw new BadRequestException("Choose a known staff role.");
  return row.role_id;
}

@Injectable()
export class AdminService {
  constructor(private readonly db: Database) {}

  async users(actor: SessionUser, query: string, offset: number) {
    const where = "WHERE u.facility_id=$1 AND u.deleted_at IS NULL AND strpos(lower(u.username::text), lower($2)) > 0";
    const [users, count] = await Promise.all([
      this.db.query<ManagedUser>(`
        SELECT ${userFields} FROM app_user u JOIN role r USING (role_id)
        ${where} ORDER BY u.username,u.user_id LIMIT ${pageSize} OFFSET $3
      `, [actor.facility.id, query, offset]),
      this.db.query<{total: string}>(`SELECT count(*) AS total FROM app_user u ${where}`, [actor.facility.id, query]),
    ]);
    return { users: users.rows, total: Number(count.rows[0]?.total ?? 0) };
  }

  async addUser(actor: SessionUser, username: string, role: string, password: string, recoveryEmail: string | null) {
    const passwordHash = await hashPassword(password);
    return this.db.transaction(async (tx) => {
      const roleId = await getRoleId(tx, role);
      const { rows: [row] } = await tx.query<{id: string}>(`
        INSERT INTO app_user (facility_id,role_id,username,password_hash,must_change_password,recovery_email)
        VALUES ($1,$2,$3,$4,true,$5) ON CONFLICT (username) DO NOTHING RETURNING user_id AS id
      `, [actor.facility.id, roleId, username, passwordHash, recoveryEmail]);
      if (!row) throw new ConflictException("This username is already in use.");
      await recordIdentityAudit(tx, {
        facilityId: actor.facility.id, actorId: actor.id, action: "identity.user_created",
        entity: "app_user", entityId: row.id, details: { role },
      });
      return { id: row.id, username, role, status: "active" as const, mustChangePassword: true, recoveryEmail, passwordResetRequired: false };
    }).catch(rethrowRecoveryConflict);
  }

  async editUser(actor: SessionUser, target: string, patch: {
    role?: string; status?: UserStatus; password?: string; recoveryEmail?: string | null;
  }) {
    const passwordHash = patch.password === undefined ? null : await hashPassword(patch.password);
    return this.db.transaction(async (tx) => {
      const { deletedAt, ...existing } = await lockUser(tx, actor, target);
      if (deletedAt) throw new NotFoundException("Staff account not found.");
      const roleId = patch.role === undefined ? null : await getRoleId(tx, patch.role);
      const recoveryEmail = patch.recoveryEmail === undefined ? existing.recoveryEmail : patch.recoveryEmail;
      await tx.query(`
        UPDATE app_user SET role_id=coalesce($1,role_id), status=coalesce($2,status),
          password_hash=coalesce($3,password_hash), updated_at=now(),
          must_change_password=CASE WHEN $3 IS NULL THEN must_change_password ELSE true END,
          password_reset_required=CASE WHEN $3 IS NULL THEN password_reset_required ELSE false END,
          recovery_email=$6
        WHERE facility_id=$4 AND user_id=$5
      `, [roleId, patch.status ?? null, passwordHash, actor.facility.id, target, recoveryEmail]);
      await tx.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", [actor.facility.id, target]);
      await tx.query("DELETE FROM identity_password_reset WHERE facility_id=$1 AND user_id=$2", [actor.facility.id, target]);
      if (passwordHash) {
        await tx.query("DELETE FROM identity_login_attempt WHERE username=$1", [existing.username.toLowerCase()]);
      }
      await recordIdentityAudit(tx, {
        facilityId: actor.facility.id, actorId: actor.id, action: "identity.user_updated",
        entity: "app_user", entityId: target,
        details: {
          ...(patch.role === undefined ? {} : { role: patch.role }),
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(passwordHash ? { passwordReset: "true" } : {}),
          ...(recoveryEmail !== existing.recoveryEmail ? { recoveryEmailChanged: "true" } : {}),
        },
      });
      return {
        ...existing,
        role: patch.role ?? existing.role,
        status: patch.status ?? existing.status,
        mustChangePassword: Boolean(passwordHash) || existing.mustChangePassword,
        recoveryEmail,
        passwordResetRequired: passwordHash ? false : existing.passwordResetRequired,
      };
    }).catch(rethrowRecoveryConflict);
  }

  async deleteUser(actor: SessionUser, target: string, reason: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const existing = await lockUser(tx, actor, target);
      if (existing.deletedAt) return;
      await tx.query(`
        UPDATE app_user SET status='disabled', deleted_at=now(), updated_at=now(),
          password_hash=NULL, mfa_secret_ciphertext=NULL, must_change_password=false,
          recovery_email=NULL, password_reset_required=false
        WHERE facility_id=$1 AND user_id=$2
      `, [actor.facility.id, target]);
      await tx.query("DELETE FROM identity_session WHERE facility_id=$1 AND user_id=$2", [actor.facility.id, target]);
      await tx.query("DELETE FROM identity_password_reset WHERE facility_id=$1 AND user_id=$2", [actor.facility.id, target]);
      await tx.query("DELETE FROM identity_login_attempt WHERE username=$1", [existing.username.toLowerCase()]);
      await recordIdentityAudit(tx, {
        facilityId: actor.facility.id, actorId: actor.id, action: "identity.user_deleted",
        entity: "app_user", entityId: target,
        details: { username: existing.username, role: existing.role, reason },
      });
    });
  }

  async roles() {
    const { rows } = await this.db.query<{code: string; name: string; permissions: string[]}>(
      "SELECT code,name,permissions FROM role ORDER BY name",
    );
    return rows;
  }

  async updateFacility(actor: SessionUser, name: string, timezone: string): Promise<Facility> {
    return this.db.transaction(async (tx) => {
      const { rows: [facility] } = await tx.query<Facility>(`
        UPDATE facility SET name=$1,timezone=$2,updated_at=now()
        WHERE facility_id=$3 RETURNING facility_id AS id,name,timezone
      `, [name, timezone, actor.facility.id]);
      if (!facility) throw new NotFoundException("Facility not found.");
      await recordIdentityAudit(tx, {
        facilityId: actor.facility.id, actorId: actor.id, action: "identity.facility_updated",
        entity: "facility", entityId: facility.id,
      });
      return facility;
    });
  }

  async audit(actor: SessionUser, userId: string | null, patientId: string | null, offset: number) {
    const where = `WHERE a.facility_id=$1
      AND ($2::uuid IS NULL OR a.user_id=$2 OR (a.entity='app_user' AND a.entity_id=$2))
      AND ($3::uuid IS NULL OR a.patient_id=$3)`;
    const [entries, count] = await Promise.all([
      this.db.query(`
        SELECT a.log_id::text AS id,a.at,a.action,a.entity,a.entity_id AS "entityId",
          a.user_id AS "userId",a.patient_id AS "patientId",u.username,
          CASE WHEN a.action='identity.user_deleted' THEN a.details->>'reason' END AS "deletionReason",
          CASE WHEN a.action='identity.user_deleted' THEN a.details->>'username' END AS "deletionUsername"
        FROM audit_log a LEFT JOIN app_user u ON u.user_id=a.user_id AND u.facility_id=a.facility_id
        ${where} ORDER BY a.at DESC,a.log_id DESC LIMIT ${pageSize} OFFSET $4
      `, [actor.facility.id, userId, patientId, offset]),
      this.db.query<{total: string}>(`SELECT count(*) AS total FROM audit_log a ${where}`, [actor.facility.id, userId, patientId]),
    ]);
    return { entries: entries.rows, total: Number(count.rows[0]?.total ?? 0) };
  }
}
