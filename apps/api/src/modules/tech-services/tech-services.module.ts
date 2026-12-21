import { Body, Controller, Get, Module, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset } from "../identity/identity.validation.js";
import { TechServices } from "./tech-services.service.js";
import { newTicket, techId, ticketAction, ticketFilters } from "./tech-services.validation.js";

@ApiTags("Tech Services")
@Controller("tech-services/tickets")
@UseGuards(SessionGuard)
class TechServicesController {
  constructor(private readonly support: TechServices) {}

  @Get()
  list(@Req() req: IdentityRequest, @Query() filters: Record<string, unknown>) {
    return this.support.tickets(signedIn(req), ticketFilters(filters), pageOffset(filters.page));
  }

  @Get("attention")
  attention(@Req() req: IdentityRequest) {
    return this.support.attention(signedIn(req));
  }

  @Post()
  @UseGuards(IdentityMutationGuard)
  create(@Req() req: IdentityRequest, @Body() body: unknown) {
    return this.support.create(signedIn(req), newTicket(body));
  }

  @Get(":id")
  detail(@Req() req: IdentityRequest, @Param("id") id: unknown, @Query("page") page: unknown) {
    return this.support.detail(signedIn(req), techId(id, "Ticket ID"), pageOffset(page));
  }

  @Patch(":id")
  @UseGuards(IdentityMutationGuard)
  update(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() body: unknown) {
    return this.support.update(signedIn(req), techId(id, "Ticket ID"), ticketAction(body));
  }
}

@Module({
  imports: [DatabaseModule, IdentityModule],
  controllers: [TechServicesController],
  providers: [TechServices],
})
export class TechServicesModule {}
