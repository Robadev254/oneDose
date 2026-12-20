import type { PoolClient } from "pg";

export async function recordIdentityAudit(client: PoolClient, event: {
  facilityId: string;
  actorId: string | null;
  action: string;
  entity: "app_user" | "facility";
  entityId: string;
  details?: Record<string, string>;
}) {
  await client.query(
    `INSERT INTO audit_log (facility_id, user_id, action, entity, entity_id, details)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [event.facilityId, event.actorId, event.action, event.entity, event.entityId, event.details ?? {}],
  );
}
