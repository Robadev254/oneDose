import { BadRequestException, Body, Controller, Get, Module, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { DatabaseModule } from "../../common/database.module.js";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import { IdentityModule } from "../identity/identity.module.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { bodyObject, pageOffset } from "../identity/identity.validation.js";
import { choice, command, id, optional, text, version } from "../inpatient/inpatient.validation.js";
import { dateInput, decimal } from "./inventory-access.js";
import { adjustmentKinds, dispatched, InventoryStockService, receiptBased } from "./inventory-stock.service.js";
import { ProcurementService } from "./procurement.service.js";

@ApiTags("Inventory and procurement")
@Controller("inventory")
@UseGuards(SessionGuard)
class InventoryController {
  constructor(private readonly purchases: ProcurementService, private readonly stock: InventoryStockService) {}

  @Get("catalogue")
  options(@Req() req: IdentityRequest, @Query("query") query: unknown) {
    return this.purchases.options(signedIn(req), optional(query,"Search",120) ?? "");
  }

  @Post("suppliers")
  @UseGuards(IdentityMutationGuard)
  supplier(@Req() req: IdentityRequest, @Body() value: unknown) {
    const { body, commandId } = command(value,["name"]);
    return this.purchases.supplier(signedIn(req),text(body.name,"Supplier name",120),commandId);
  }

  @Get("orders")
  orders(@Req() req: IdentityRequest, @Query() filters: Record<string,unknown>) {
    return this.purchases.list(signedIn(req),choice(filters.status ?? "all","Status",["all","draft","ordered","part_received","received","cancelled"]),
      optional(filters.query,"Search",120) ?? "",pageOffset(filters.page));
  }

  @Get("orders/:id")
  order(@Req() req: IdentityRequest, @Param("id") key: string, @Query("page") page: unknown) {
    return this.purchases.detail(signedIn(req),id(key,"Purchase order"),pageOffset(page));
  }

  @Post("orders")
  @UseGuards(IdentityMutationGuard)
  create(@Req() req: IdentityRequest, @Body() value: unknown) {
    const { body, commandId } = command(value,["supplier","lines"]);
    if (!Array.isArray(body.lines) || body.lines.length<1 || body.lines.length>25) {
      throw new BadRequestException("Add between 1 and 25 order lines.");
    }
    const lines=body.lines.map((value:unknown) => {
      const input=bodyObject(value,["itemId","quantity","unitCost"]);
      return { itemId:id(input.itemId,"Item"),quantity:decimal(input.quantity,"quantity"),unitCost:decimal(input.unitCost,"unit cost",2,true) };
    });
    if (new Set(lines.map(({ itemId }) => itemId)).size!==lines.length) throw new BadRequestException("Use one line per catalogue item.");
    return this.purchases.create(signedIn(req),id(body.supplier,"Supplier"),lines,commandId);
  }

  @Post("orders/:id/decision")
  @UseGuards(IdentityMutationGuard)
  orderDecision(@Req() req: IdentityRequest,@Param("id") key:string,@Body() value:unknown) {
    const { body,commandId }=command(value,["action","reason"]);
    const action=choice(body.action,"Decision",["approve","cancel"]);
    return this.purchases.decide(signedIn(req),id(key,"Purchase order"),action,
      action==="cancel" ? text(body.reason,"Cancellation reason",500) : null,commandId);
  }

  @Post("orders/:id/receipts")
  @UseGuards(IdentityMutationGuard)
  receive(@Req() req: IdentityRequest,@Param("id") key:string,@Body() value:unknown) {
    const { body,commandId }=command(value,["lineId","batchNo","expiry","quantity","reference"]);
    return this.purchases.receive(signedIn(req),id(key,"Purchase order"),{
      lineId:id(body.lineId,"Purchase order line"),batchNo:text(body.batchNo,"Lot code",80),
      expiry:body.expiry ? dateInput(body.expiry,"Expiry") : null,quantity:decimal(body.quantity,"quantity"),
      reference:text(body.reference,"Delivery reference",100),
    },commandId);
  }

  @Get("batches")
  batches(@Req() req: IdentityRequest,@Query() filters:Record<string,unknown>) {
    return this.stock.list(signedIn(req),choice(filters.status ?? "all","Status",["all","available","quarantined","recalled","disposed","expired"]),
      optional(filters.query,"Search",120) ?? "",pageOffset(filters.page));
  }

  @Get("batches/:id")
  batch(@Req() req: IdentityRequest,@Param("id") key:string,@Query("page") page:unknown) {
    return this.stock.detail(signedIn(req),id(key,"Batch"),pageOffset(page));
  }

  @Get("batches/:id/sources")
  sources(@Req() req: IdentityRequest,@Param("id") key:string,@Query("page") page:unknown,@Query("type") type:unknown) {
    return this.stock.sources(signedIn(req),id(key,"Batch"),pageOffset(page),choice(type ?? "all","Source type",["all","receipt","dispense"]));
  }

  @Post("batches/:id/safety")
  @UseGuards(IdentityMutationGuard)
  safety(@Req() req: IdentityRequest,@Param("id") key:string,@Body() value:unknown) {
    const { body,commandId }=command(value,["status","reason"]);
    return this.stock.safety(signedIn(req),id(key,"Batch"),choice(body.status,"Lot status",["quarantined","recalled"]),
      text(body.reason,"Safety reason",500),commandId);
  }

  @Post("batches/:id/adjustments")
  @UseGuards(IdentityMutationGuard)
  request(@Req() req: IdentityRequest,@Param("id") key:string,@Body() value:unknown) {
    const { body,commandId }=command(value,["kind","amount","reason","source","revision"]);
    const kind=choice(body.kind,"Stock action",adjustmentKinds);
    return this.stock.request(signedIn(req),id(key,"Batch"),{
      kind,amount:decimal(body.amount,"quantity",3,kind==="count"),reason:text(body.reason,"Reason",500),
      source:dispatched(kind) || receiptBased(kind) ? id(body.source,"Source record") : null,revision:version(body.revision),
    },commandId);
  }

  @Get("adjustments")
  requests(@Req() req: IdentityRequest,@Query() filters:Record<string,unknown>) {
    return this.stock.requests(signedIn(req),choice(filters.status ?? "pending","Status",["pending","approved","rejected","all"]),pageOffset(filters.page));
  }

  @Post("adjustments/:id/decision")
  @UseGuards(IdentityMutationGuard)
  decide(@Req() req: IdentityRequest,@Param("id") key:string,@Body() value:unknown) {
    const { body,commandId }=command(value,["decision","reason"]);
    return this.stock.decide(signedIn(req),id(key,"Stock request"),choice(body.decision,"Decision",["approved","rejected"]),
      text(body.reason,"Review note",500),commandId);
  }
}

@Module({
  imports:[DatabaseModule,IdentityModule],controllers:[InventoryController],providers:[ProcurementService,InventoryStockService],
})
export class InventoryModule {}
