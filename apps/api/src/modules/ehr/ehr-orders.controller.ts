import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { pageOffset, textField, uuid } from "../identity/identity.validation.js";
import { EhrGuard } from "./ehr.http.js";
import { EhrOrdersService } from "./ehr-orders.service.js";
import { cancelOrderInput, clinicalOrderKind, signOrderInput } from "./ehr-orders.validation.js";

@ApiTags("Clinical orders and results")
@Controller("ehr")
@UseGuards(SessionGuard, EhrGuard)
export class EhrOrdersController {
  constructor(private readonly orders: EhrOrdersService) {}

  @Get("order-catalogue")
  catalogue(@Req() req: IdentityRequest, @Query("kind") kind: unknown, @Query("query") query: unknown, @Query("page") page: unknown) {
    const search = query === undefined ? "" : textField(query, "Catalogue search", 0, 128).trim();
    return this.orders.catalogue(signedIn(req), clinicalOrderKind(kind), search, pageOffset(page));
  }

  @Get("visits/:visitId/orders")
  list(@Req() req: IdentityRequest, @Param("visitId") visitId: string) {
    return this.orders.list(signedIn(req), uuid(visitId, "Visit").toLowerCase());
  }

  @Post("visits/:visitId/orders")
  @UseGuards(IdentityMutationGuard)
  sign(@Req() req: IdentityRequest, @Param("visitId") visitId: string, @Body() data: unknown) {
    return this.orders.sign(signedIn(req), uuid(visitId, "Visit").toLowerCase(), signOrderInput(data));
  }

  @Patch("visits/:visitId/orders/:orderId")
  @UseGuards(IdentityMutationGuard)
  cancel(@Req() req: IdentityRequest, @Param("visitId") visitId: string, @Param("orderId") orderId: string, @Body() data: unknown) {
    return this.orders.cancel(
      signedIn(req), uuid(visitId, "Visit").toLowerCase(), uuid(orderId, "Order").toLowerCase(), cancelOrderInput(data),
    );
  }

  @Get("visits/:visitId/results")
  results(@Req() req: IdentityRequest, @Param("visitId") visitId: string) {
    return this.orders.results(signedIn(req), uuid(visitId, "Visit").toLowerCase());
  }
}
