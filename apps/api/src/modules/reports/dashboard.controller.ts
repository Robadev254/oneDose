import { Controller, ForbiddenException, Get, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Database } from "../../common/database.js";
import { SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { facilityZone } from "../inventory/inventory-access.js";

@ApiTags("Facility reports")
@Controller("dashboard")
@UseGuards(SessionGuard)
export class DashboardController {
  constructor(private readonly db: Database) {}

  @Get("summary")
  async summary(@Req() req: IdentityRequest) {
    const actor = signedIn(req);
    if (actor.mustChangePassword || actor.role === "patient") {
      throw new ForbiddenException("Staff access is required.");
    }

    const reports = ["admin", "doctor", "manager"].includes(actor.role) && actor.permissions.includes("reports");
    const scheduling = ["admin", "registrar", "doctor", "nurse"].includes(actor.role) && actor.permissions.includes("scheduling");
    const beds = reports || (["registrar", "doctor", "nurse"].includes(actor.role) && actor.permissions.includes("adt"));
    const finance = (["admin", "billing"].includes(actor.role) && actor.permissions.includes("billing")) || (actor.role === "manager" && reports);
    if (!reports && !scheduling && !beds && !finance) return { operations: null, beds: null, collections: null };

    const { rows: [summary] } = await this.db.query(`
      WITH today AS (SELECT (now() AT TIME ZONE $2)::date AS day),
      days AS (SELECT day - offset_days AS day FROM today CROSS JOIN generate_series(0, 6) AS offset_days),
      flow AS (
        SELECT d.day, count(v.visit_id)::int AS count
        FROM days d LEFT JOIN visit v ON $3 AND v.facility_id=$1 AND v.status<>'cancelled'
          AND v.opened_at>=d.day::timestamp AT TIME ZONE $2
          AND v.opened_at<(d.day+1)::timestamp AT TIME ZONE $2
        GROUP BY d.day
      )
      SELECT CASE WHEN $3 THEN jsonb_build_object(
        'arrivals', (SELECT count FROM flow WHERE day=t.day),
        'booked', (SELECT count(*)::int FROM appointment WHERE facility_id=$1 AND status='booked'
          AND start_at>=t.day::timestamp AT TIME ZONE $2 AND start_at<(t.day+1)::timestamp AT TIME ZONE $2),
        'flow', (SELECT jsonb_agg(jsonb_build_object('day', to_char(day, 'YYYY-MM-DD'), 'count', count) ORDER BY day) FROM flow),
        'queues', (SELECT coalesce(jsonb_agg(waiting ORDER BY waiting.count DESC, waiting.name), '[]') FROM (
          SELECT d.department_id AS "departmentId", d.name, count(*)::int AS count, min(q.created_at) AS "oldestTicketAt"
          FROM queue_ticket q JOIN department d USING (facility_id, department_id)
          JOIN visit v USING (facility_id, visit_id)
          WHERE q.facility_id=$1 AND q.service_day=t.day AND q.status='waiting' AND v.status='open'
          GROUP BY d.department_id, d.name
        ) waiting)
      ) END AS operations,
      CASE WHEN $4 THEN (SELECT jsonb_build_object('total', count(*)::int,
        'occupied', count(*) FILTER (WHERE status='occupied')::int) FROM bed WHERE facility_id=$1) END AS beds,
      CASE WHEN $5 THEN (SELECT coalesce(jsonb_agg(receipts ORDER BY receipts.currency), '[]') FROM (
        SELECT currency::text, sum(amount)::text AS amount FROM payment WHERE facility_id=$1 AND status='settled'
          AND paid_at>=t.day::timestamp AT TIME ZONE $2 AND paid_at<(t.day+1)::timestamp AT TIME ZONE $2
        GROUP BY currency
      ) receipts) END AS collections
      FROM today t
    `, [actor.facility.id, facilityZone(actor), reports || scheduling, beds, finance]);
    return summary;
  }
}
