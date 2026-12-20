import { BadRequestException, Controller, ForbiddenException, Get, Module, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Database } from "../../common/database.js";
import { DatabaseModule } from "../../common/database.module.js";
import { SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { choice } from "../inpatient/inpatient.validation.js";
import { dateInput, facilityZone } from "../inventory/inventory-access.js";
import { DashboardController } from "./dashboard.controller.js";

const period = `WITH bounds AS (
  SELECT $2::date::timestamp AT TIME ZONE $4 AS first_at,
    ($3::date+1)::timestamp AT TIME ZONE $4 AS end_at
)`;

const operational = `${period}
SELECT (SELECT count(*)::int FROM visit WHERE facility_id=$1 AND status<>'cancelled' AND opened_at>=first_at AND opened_at<end_at) AS "visitsOpened",
  (SELECT count(*)::int FROM visit WHERE facility_id=$1 AND clinical_completed_at>=first_at AND clinical_completed_at<end_at) AS "visitsCompleted",
  (SELECT count(*)::int FROM admission WHERE facility_id=$1 AND admitted_at>=first_at AND admitted_at<end_at) AS admissions,
  (SELECT count(*)::int FROM admission WHERE facility_id=$1 AND discharged_at>=first_at AND discharged_at<end_at) AS departures,
  (SELECT count(*)::int FROM released_diagnostic_version WHERE facility_id=$1 AND released_at>=first_at AND released_at<end_at) AS "diagnosticReleases",
  (SELECT count(*)::int FROM dispense WHERE facility_id=$1 AND dispensed_at>=first_at AND dispensed_at<end_at) AS handovers,
  (SELECT count(*)::int FROM queue_ticket WHERE facility_id=$1 AND status IN ('waiting','called','in_service','skipped')) AS "activeQueue",
  (SELECT count(*)::int FROM admission WHERE facility_id=$1 AND discharged_at IS NULL) AS "activeAdmissions"
FROM bounds`;

const stock = `${period}, lots AS (
  SELECT b.item_id,b.status,b.qty_on_hand,b.expiry_date,
    (b.status='available' AND b.qty_on_hand>0 AND (b.expiry_date>=(now() AT TIME ZONE $4)::date OR
      (b.expiry_date IS NULL AND i.category<>'drug'))) AS eligible, b.batch_id,i.deleted_at
  FROM stock_batch b JOIN item i USING (facility_id,item_id) WHERE b.facility_id=$1
), levels AS (
  SELECT i.item_id,i.reorder_level,coalesce(sum(l.qty_on_hand) FILTER (WHERE l.eligible),0) AS quantity
  FROM item i LEFT JOIN lots l USING (item_id)
  WHERE i.facility_id=$1 AND i.deleted_at IS NULL GROUP BY i.item_id,i.reorder_level
), movements AS (
  SELECT type,count(*)::int AS entries FROM stock_movement m,bounds WHERE m.facility_id=$1
    AND m.recorded_at>=first_at AND m.recorded_at<end_at GROUP BY type
), ledger AS (
  SELECT batch_id,sum(quantity_delta) AS quantity FROM stock_movement WHERE facility_id=$1 GROUP BY batch_id
)
SELECT (SELECT count(*)::int FROM lots WHERE eligible AND deleted_at IS NULL) AS "availableLots",
  (SELECT count(*)::int FROM lots WHERE status IN ('quarantined','recalled') AND qty_on_hand>0) AS "heldLots",
  (SELECT count(*)::int FROM lots WHERE qty_on_hand>0 AND expiry_date<(now() AT TIME ZONE $4)::date) AS "expiredLots",
  (SELECT count(*)::int FROM levels WHERE reorder_level>0 AND quantity<=reorder_level) AS "atReorderLevel",
  (SELECT count(*)::int FROM lots l LEFT JOIN ledger m USING (batch_id) WHERE l.qty_on_hand<>coalesce(m.quantity,0)) AS "ledgerDifferences",
  (SELECT count(*)::int FROM inventory_adjustment WHERE facility_id=$1 AND status='pending') AS "pendingStockReviews",
  (SELECT coalesce(jsonb_agg(movements ORDER BY type),'[]') FROM movements) AS movements`;

const finance = `${period}, grouped AS (
  SELECT 'invoiced' AS metric,currency::text,sum(amount_patient) AS amount,count(*)::int AS entries FROM invoice,bounds
  WHERE facility_id=$1 AND status IN ('issued','partially_paid','paid') AND issued_at>=first_at AND issued_at<end_at GROUP BY currency
  UNION ALL
  SELECT 'collected_' || method,currency::text,sum(amount),count(*)::int FROM payment,bounds
  WHERE facility_id=$1 AND status='settled' AND paid_at>=first_at AND paid_at<end_at GROUP BY method,currency
  UNION ALL
  SELECT 'approved_credit',i.currency::text,sum(c.amount_minor)/100::numeric,count(*)::int
  FROM billing_credit c JOIN invoice i USING (facility_id,invoice_id),bounds
  WHERE c.facility_id=$1 AND c.status='approved' AND c.decided_at>=first_at AND c.decided_at<end_at GROUP BY i.currency
)
SELECT metric,currency,amount::numeric(20,2)::text AS amount,entries FROM grouped ORDER BY currency,metric`;

@ApiTags("Facility reports")
@Controller("reports")
@UseGuards(SessionGuard)
class ReportsController {
  constructor(private readonly db: Database) {}

  @Get("summary")
  summary(@Req() req: IdentityRequest,@Query() filters:Record<string,unknown>) {
    const actor=signedIn(req);
    if (actor.mustChangePassword || !["doctor","admin","manager"].includes(actor.role) || !actor.permissions.includes("reports")) {
      throw new ForbiddenException("Facility reporting access is required.");
    }
    const scope=choice(filters.scope ?? "operations","Report",["operations","stock","finance"]);
    if (actor.role==="doctor" && scope!=="operations") throw new ForbiddenException("This report requires facility management access.");
    const from=dateInput(filters.from,"Start date");
    const to=dateInput(filters.to,"End date");
    const difference=Date.parse(to)-Date.parse(from);
    if (difference<0 || difference>=90*86400000) throw new BadRequestException("Choose a date range of up to 90 days.");
    const timezone=facilityZone(actor);
    return this.db.query({operations:operational,stock,finance}[scope],[actor.facility.id,from,to,timezone])
      .then(({ rows }) => ({ from,to,timezone,scope,generatedAt:new Date().toISOString(),rows }));
  }
}

@Module({ imports:[DatabaseModule,IdentityModule],controllers:[ReportsController,DashboardController] })
export class ReportsModule {}
