import { BadRequestException, Controller, ForbiddenException, Get, Module, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { notificationStatuses } from "@onedose/shared";
import type { NotificationLogEntry } from "@onedose/shared";
import { Database } from "../../common/database.js";
import { DatabaseModule } from "../../common/database.module.js";
import { SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";

@ApiTags("Notifications")
@Controller("notifications")
@UseGuards(SessionGuard)
class NotificationsController {
  constructor(private readonly db: Database) {}

  @Get()
  async list(@Req() req: IdentityRequest, @Query("status") status: unknown, @Query("page") page: unknown) {
    const actor = signedIn(req);
    if (actor.mustChangePassword || !["admin", "manager"].includes(actor.role) || !actor.permissions.includes("notifications")) {
      throw new ForbiddenException("Notification access is required.");
    }
    if (status !== undefined && (typeof status !== "string" || !Object.hasOwn(notificationStatuses, status))) {
      throw new BadRequestException("Notification status is invalid.");
    }
    const { rows: [result] } = await this.db.query<{ items: NotificationLogEntry[]; total: number }>(`
      WITH matches AS (
        SELECT notification_id AS id, channel, template_key AS template, status, created_at AS "createdAt"
        FROM notification WHERE facility_id=$1 AND ($2::text IS NULL OR status=$2)
      ), page AS (
        SELECT * FROM matches ORDER BY "createdAt" DESC,id DESC LIMIT 25 OFFSET $3
      )
      SELECT coalesce(jsonb_agg(page ORDER BY "createdAt" DESC,id DESC), '[]') AS items,
        (SELECT count(*)::int FROM matches) AS total FROM page
    `, [actor.facility.id, status ?? null, pageOffset(page)]);
    return result!;
  }
}

@Module({ imports: [IdentityModule, DatabaseModule], controllers: [NotificationsController] })
export class NotificationsModule {}
