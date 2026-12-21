import { Controller, Get, Module, NotFoundException, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { DemoPortalSnapshot } from "@onedose/shared";
import { Database } from "../../common/database.js";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityAdminGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";

@ApiTags("Patient Portal")
@Controller("portal/preview")
@UseGuards(SessionGuard, IdentityAdminGuard)
class DemoPortalController {
  constructor(private readonly db: Database) {}

  @Get()
  async preview(@Req() req: IdentityRequest): Promise<{ snapshot: DemoPortalSnapshot | null }> {
    if (!["development", "test"].includes(process.env.NODE_ENV ?? "")) throw new NotFoundException();
    const actor = signedIn(req);
    const { rows: [preview] } = await this.db.query<{ snapshot: DemoPortalSnapshot }>(`
      SELECT snapshot FROM demo_portal_snapshot JOIN facility USING (facility_id)
      WHERE facility_id=$1 AND code='DEMO'
    `, [actor.facility.id]);
    return { snapshot: preview?.snapshot ?? null };
  }
}

@Module({ imports: [IdentityModule, DatabaseModule], controllers: [DemoPortalController] })
export class PortalModule {}
