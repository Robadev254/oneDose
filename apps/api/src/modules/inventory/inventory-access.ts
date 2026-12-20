import { createHash } from "node:crypto";
import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import type { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";

export function inventoryAccess(actor: SessionUser, level: "read" | "operate" | "approve" | "pharmacy" = "read") {
  const roles = {
    read: ["inventory","pharmacist","manager","admin"], operate: ["inventory","pharmacist"],
    approve: ["manager","admin"], pharmacy: ["pharmacist"],
  };
  if (actor.mustChangePassword || !roles[level].includes(actor.role) || !actor.permissions.includes("inventory")) {
    throw new ForbiddenException("Your role cannot perform this inventory action.");
  }
}

export function inventoryCommand(db: Database, actor: SessionUser, commandId: string, key: string, input: object,
  apply: (tx: PoolClient) => Promise<string>) {
  const fingerprint = createHash("sha256").update(JSON.stringify([key,input])).digest("hex");
  const values = [actor.facility.id,actor.id,commandId];
  return db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 235082))", [values.join("/")]);
    const { rows: [previous] } = await tx.query<{ id: string; fingerprint: string }>(`
      SELECT result_id AS id,fingerprint FROM inventory_command WHERE facility_id=$1 AND actor_id=$2 AND command_id=$3
    `, values);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new ConflictException("This command was already used for a different action.");
      return { id: previous.id };
    }
    const id = await apply(tx);
    await tx.query("INSERT INTO inventory_command (facility_id,actor_id,command_id,fingerprint,result_id) VALUES ($1,$2,$3,$4,$5)",
      [...values,fingerprint,id]);
    return { id };
  });
}

export function inventoryAudit(tx: PoolClient, actor: SessionUser, action: string, entity: string, id: string) {
  return tx.query("INSERT INTO audit_log (facility_id,user_id,action,entity,entity_id) VALUES ($1,$2,$3,$4,$5)",
    [actor.facility.id,actor.id,`inventory.${action}`,entity,id]);
}

export function facilityZone(actor: SessionUser) {
  return new Intl.DateTimeFormat("en", { timeZone: actor.facility.timezone }).resolvedOptions().timeZone;
}

export function decimal(value: unknown, label: string, scale = 3, allowZero = false) {
  const integerDigits = scale === 3 ? 11 : 10;
  if (typeof value !== "string" || !new RegExp(`^\\d{1,${integerDigits}}(?:\\.\\d{1,${scale}})?$`).test(value)
      || (!allowZero && Number(value) === 0)) throw new BadRequestException(`Enter a valid ${label} with up to ${scale} decimal places.`);
  const [whole, fraction = ""] = value.split(".");
  return `${whole!.replace(/^0+(?=\d)/, "")}.${fraction.padEnd(scale, "0")}`;
}

export function dateInput(value: unknown, label: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")
      || !Number.isFinite(Date.parse(`${value}T00:00:00Z`))
      || new Date(`${value}T00:00:00Z`).toISOString().slice(0,10) !== value) {
    throw new BadRequestException(`${label} must be a valid date.`);
  }
  return value;
}
