import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Delete, Query, Req, UseGuards } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { IdentityMutationGuard, SessionGuard, signedIn } from "../identity/auth.http.js";
import type { IdentityRequest } from "../identity/identity.types.js";
import { bodyObject, pageOffset, textField, uuid } from "../identity/identity.validation.js";
import { BillingGuard, maxMinor } from "./billing-access.js";
import { BillingInvoicesService } from "./billing-invoices.service.js";
import { BillingLedgerService } from "./billing-ledger.service.js";

const revision = (value: unknown) => whole(value, "Invoice revision", 1, 2147483647);
const identifier = (value: unknown, label: string) => uuid(value, label).toLowerCase();
const queryText = (value: unknown) => value === undefined ? "" : textField(value, "Search", 0, 128).trim();

function whole(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new BadRequestException(`${label} is outside the accepted range.`);
  }
  return value;
}

function reason(value: unknown) {
  const reason = textField(value, "Reason", 0, 500).trim();
  if (!reason) throw new BadRequestException("Enter a reason.");
  return reason;
}

function effectiveDate(value: unknown) {
  const input = textField(value, "Effective date", 10, 10);
  const date = new Date(`${input}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || input.startsWith("0000-") ||
    !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input) {
    throw new BadRequestException("Enter a valid effective date.");
  }
  return input;
}

@ApiTags("Billing and Cashier")
@Controller("billing")
@UseGuards(SessionGuard, BillingGuard)
export class BillingController {
  constructor(private readonly invoices: BillingInvoicesService, private readonly ledger: BillingLedgerService) {}

  @Get("visits")
  visits(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.invoices.visits(signedIn(req), queryText(query), pageOffset(page));
  }

  @Get("prices")
  prices(@Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown) {
    return this.invoices.prices(signedIn(req), queryText(query), pageOffset(page));
  }

  @Post("prices")
  @UseGuards(IdentityMutationGuard)
  setPrice(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["serviceId", "priceMinor", "effectiveFrom"]);
    return this.invoices.setPrice(signedIn(req), identifier(body.serviceId, "Service"),
      whole(body.priceMinor, "Price in cents", 0, maxMinor), effectiveDate(body.effectiveFrom));
  }

  @Get("invoices")
  invoicesList(
    @Req() req: IdentityRequest, @Query("query") query: unknown, @Query("page") page: unknown, @Query("status") input: unknown,
  ) {
    const status = input === undefined ? "open" : textField(input, "Status", 1, 32);
    if (!["open", "all", "draft", "issued", "partially_paid", "paid", "void", "credits"].includes(status)) {
      throw new BadRequestException("Choose an invoice status.");
    }
    return this.invoices.invoices(signedIn(req), queryText(query), status, pageOffset(page));
  }

  @Post("invoices")
  @UseGuards(IdentityMutationGuard)
  createInvoice(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["visitId", "requestId"]);
    return this.invoices.create(signedIn(req), identifier(body.visitId, "Visit"), identifier(body.requestId, "Invoice command"));
  }

  @Get("invoices/:id")
  invoice(@Req() req: IdentityRequest, @Param("id") id: unknown) {
    return this.invoices.read(signedIn(req), identifier(id, "Invoice"));
  }

  @Patch("invoices/:id")
  @UseGuards(IdentityMutationGuard)
  updateInvoice(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["action", "revision", "reason"]);
    if (body.action !== "issue" && body.action !== "void") throw new BadRequestException("Choose issue or void.");
    if (body.action === "issue" && body.reason !== undefined) throw new BadRequestException("Only voiding requires a reason.");
    return this.invoices.transition(signedIn(req), identifier(id, "Invoice"), body.action,
      revision(body.revision), body.action === "void" ? reason(body.reason) : null);
  }

  @Post("invoices/:id/lines")
  @UseGuards(IdentityMutationGuard)
  saveLine(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["serviceId", "quantity", "revision"]);
    return this.invoices.saveLine(signedIn(req), identifier(id, "Invoice"), identifier(body.serviceId, "Service"),
      whole(body.quantity, "Quantity", 1, 1000), revision(body.revision));
  }

  @Delete("invoices/:id/lines/:line")
  @UseGuards(IdentityMutationGuard)
  deleteLine(@Req() req: IdentityRequest, @Param("id") id: unknown, @Param("line") line: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["revision"]);
    return this.invoices.removeLine(signedIn(req), identifier(id, "Invoice"), identifier(line, "Charge"), revision(body.revision));
  }

  @Get("shifts")
  shifts(@Req() req: IdentityRequest, @Query("page") page: unknown) {
    return this.ledger.shifts(signedIn(req), pageOffset(page));
  }

  @Get("shifts/current")
  currentShift(@Req() req: IdentityRequest) {
    return this.ledger.activeShift(signedIn(req));
  }

  @Post("shifts")
  @UseGuards(IdentityMutationGuard)
  openShift(@Req() req: IdentityRequest, @Body() data: unknown) {
    const body = bodyObject(data, ["openingMinor", "requestId"]);
    return this.ledger.openShift(signedIn(req), whole(body.openingMinor, "Opening cash in cents", 0, maxMinor),
      identifier(body.requestId, "Shift command"));
  }

  @Post("shifts/:id/close")
  @UseGuards(IdentityMutationGuard)
  closeShift(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["countedMinor", "note"]);
    return this.ledger.closeShift(signedIn(req), identifier(id, "Cash shift"),
      whole(body.countedMinor, "Counted cash in cents", 0, maxMinor), body.note === undefined ? null : reason(body.note));
  }

  @Post("invoices/:id/payments")
  @UseGuards(IdentityMutationGuard)
  payments(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["revision", "requestId", "method", "amountMinor", "reference"]);
    const method = body.method;
    if (method !== "cash" && method !== "mpesa") throw new BadRequestException("Choose cash or manual M-Pesa.");
    const reference = method === "mpesa" ? textField(body.reference, "Payment reference", 4, 40).trim().toUpperCase() : null;
    if ((reference !== null && !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(reference))
      || (method === "cash" && body.reference !== undefined)) {
      throw new BadRequestException("Enter a valid reference for a manual M-Pesa payment.");
    }
    return this.ledger.recordPayment(signedIn(req), identifier(id, "Invoice"), {
      revision: revision(body.revision), requestId: identifier(body.requestId, "Payment command"),
      method, reference, amountMinor: whole(body.amountMinor, "Amount in cents", 1, maxMinor),
    });
  }

  @Post("invoices/:id/credits")
  @UseGuards(IdentityMutationGuard)
  credit(@Req() req: IdentityRequest, @Param("id") id: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["revision", "requestId", "amountMinor", "reason"]);
    return this.ledger.requestCredit(signedIn(req), identifier(id, "Invoice"), {
      revision: revision(body.revision), requestId: identifier(body.requestId, "Credit command"),
      amountMinor: whole(body.amountMinor, "Credit in cents", 1, maxMinor), reason: reason(body.reason),
    });
  }

  @Patch("invoices/:id/credits/:credit")
  @UseGuards(IdentityMutationGuard)
  decision(@Req() req: IdentityRequest, @Param("id") id: unknown, @Param("credit") credit: unknown, @Body() data: unknown) {
    const body = bodyObject(data, ["action", "reason"]);
    if (body.action !== "approve" && body.action !== "reject") throw new BadRequestException("Choose approve or reject.");
    return this.ledger.decideCredit(signedIn(req), identifier(id, "Invoice"), identifier(credit, "Credit"),
      body.action === "approve", reason(body.reason));
  }
}
