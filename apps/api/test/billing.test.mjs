import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("billing");
const { request } = harness;
const password = "Billing-test-only-1487!";
const day = (offset = 0) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(Date.now() + offset * 86400000));

let db;
let cashier;
let editor;
let foreign;
let admin;
let registrar;
let activePatient;
let visit;
let spareVisit;
let service;
let otherService;
let invoice;
let shift;
let cashReceipt;

function billing(method, path, body, actor = cashier, options = {}) {
  return request(method, `billing/${path}`, { body, cookie: actor.cookie, ...options });
}

function detail(actor) {
  return billing("GET", `invoices/${invoice.id}`, undefined, actor).then((result) => expectStatus(result, 200));
}

async function signIn(name) {
  const response = await request("POST", "auth/login", { body: { username: `billing_${name}`, password } });
  return { user: expectStatus(response, 200), cookie: authCookie(response) };
}

async function checkIn(firstName, departmentId) {
  const person = expectStatus(await request("POST", "patients", {
    cookie: registrar.cookie,
    body: { firstName, lastName: "Billing Fixture", dob: "1992-06-01", sex: "unknown", identityStatus: "verified" },
  }), 201);
  const ticket = expectStatus(await request("POST", "scheduling/walk-ins", {
    cookie: registrar.cookie, body: { patientId: person.id, departmentId },
  }), 201);
  return { person, visitId: ticket.visitId };
}

before(async () => {
  db = await harness.start({
    restrictedRuntime: true,
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const hash = await hashPassword(password);
      await database.query("INSERT INTO facility (code,name) VALUES ('BILLING-OTHER','Other billing fixture')");
      await database.query(`
        INSERT INTO app_user (facility_id,role_id,username,password_hash)
        SELECT f.facility_id,r.role_id,'billing_' || accounts.username,$1
        FROM (VALUES ('DEMO','billing','cashier'),('DEMO','billing','editor'),('DEMO','admin','admin'),
          ('DEMO','registrar','registrar'),('BILLING-OTHER','billing','foreign')) AS accounts(facility,role,username)
        JOIN facility f ON f.code=accounts.facility JOIN role r ON r.code=accounts.role
      `, [hash]);
    },
  });
  [cashier, editor, foreign, admin, registrar] = await Promise.all(["cashier", "editor", "foreign", "admin", "registrar"].map(signIn));
  const { departments } = expectStatus(await request("GET", "scheduling/options", { cookie: registrar.cookie }), 200);
  const clinical = departments.find(({ type }) => type === "clinical");
  const first = await checkIn("Maple", clinical.id);
  activePatient = first.person;
  visit = first.visitId;
  spareVisit = (await checkIn("Sorrel", clinical.id)).visitId;
  const { rows } = await db.query("SELECT service_id AS id,code FROM service_catalogue WHERE code IN ('DEMO-CONSULT','DEMO-LAB')");
  service = rows.find(({ code }) => code === "DEMO-CONSULT").id;
  otherService = rows.find(({ code }) => code === "DEMO-LAB").id;
});

after(harness.stop);

test("billing worklists and writes enforce role, facility and request guard", async () => {
  expectStatus(await request("GET", "billing/invoices"), 401);
  expectStatus(await billing("GET", "visits", undefined, registrar), 403);
  expectStatus(await billing("POST", "invoices", { visitId: visit, requestId: randomUUID() }, admin), 403);
  expectStatus(await billing("POST", "invoices", { visitId: visit, requestId: randomUUID() }, foreign), 404);
  expectStatus(await billing("POST", "invoices", { visitId: visit, requestId: randomUUID() }, cashier, { marker: false }), 403);
  const response = await billing("GET", `visits?query=${activePatient.mrn}`);
  assert.equal(response.cacheControl, "no-store");
  assert.equal(expectStatus(response, 200).visits[0].id, visit);
  assert.equal(expectStatus(await billing("GET", "visits", undefined, foreign), 200).total, 0);
});

test("administrators create effective-dated prices and cannot replace a recorded rate", async () => {
  const input = { serviceId: otherService, priceMinor: 12345, effectiveFrom: day() };
  expectStatus(await billing("POST", "prices", input), 403);
  expectStatus(await billing("POST", "prices", { ...input, effectiveFrom: "2030-02-30" }, admin), 400);
  const first = expectStatus(await billing("POST", "prices", input, admin), 201);
  const repeat = expectStatus(await billing("POST", "prices", input, admin), 201);
  assert.equal(first.id, repeat.id);
  expectStatus(await billing("POST", "prices", { ...input, priceMinor: 20000 }, admin), 409);
  expectStatus(await billing("POST", "prices", { ...input, priceMinor: 13000, effectiveFrom: day(2) }, admin), 201);
  const { prices } = expectStatus(await billing("GET", "prices?query=DEMO-LAB"), 200);
  assert.equal(prices[0].priceMinor, 12345);
  assert.equal(prices[0].nextPriceMinor, 13000);
});

test("creating an invoice is idempotent and prevents competing active invoices on the same visit", async () => {
  const command = { visitId: visit, requestId: randomUUID() };
  const results = await Promise.all([billing("POST", "invoices", command), billing("POST", "invoices", command)]);
  [invoice] = results.map((result) => expectStatus(result, 201));
  assert.equal(invoice.id, results[1].body.id);
  assert.match(invoice.number, /^INV-\d+$/);
  assert.equal(invoice.status, "draft");
  expectStatus(await billing("POST", "invoices", { ...command, requestId: randomUUID() }, editor), 409);
  expectStatus(await billing("POST", "invoices", { ...command, visitId: spareVisit }), 409);
  expectStatus(await billing("GET", `invoices/${invoice.id}`, undefined, foreign), 404);
  assert.equal(expectStatus(await billing("GET", "invoices?status=open", undefined, admin), 200).total, 1);
});

test("invoice charges take a catalogue snapshot and freeze when issued", async () => {
  const path = `invoices/${invoice.id}`;
  expectStatus(await billing("PATCH", path, { action: "issue", revision: invoice.revision }), 409);
  expectStatus(await billing("POST", `${path}/lines`, { revision: invoice.revision, serviceId: service, quantity: 2, priceMinor: 1 }), 400);
  const priced = expectStatus(await billing("POST", `${path}/lines`, {
    revision: invoice.revision, serviceId: otherService, quantity: 2,
  }), 201);
  assert.equal(priced.totalMinor, 24690);
  assert.ok(priced.lines[0].priceId);
  const removed = expectStatus(await billing("DELETE", `${path}/lines/${priced.lines[0].id}`, { revision: priced.revision }), 200);
  assert.equal(removed.totalMinor, 0);
  expectStatus(await billing("POST", `${path}/lines`, { revision: invoice.revision, serviceId: service, quantity: 2 }), 409);
  const saved = expectStatus(await billing("POST", `${path}/lines`, { revision: removed.revision, serviceId: service, quantity: 2 }), 201);
  assert.equal(saved.totalMinor, 100000);
  invoice = expectStatus(await billing("PATCH", path, { action: "issue", revision: saved.revision }), 200);
  assert.equal(invoice.status, "issued");
  assert.equal(invoice.balanceMinor, 100000);
  expectStatus(await billing("DELETE", `${path}/lines/${saved.lines[0].id}`, { revision: invoice.revision }), 409);
});

test("payments require an open shift and opening a shift is idempotent", async () => {
  const payment = { revision: invoice.revision, amountMinor: 1000, method: "cash", requestId: randomUUID() };
  expectStatus(await billing("POST", `invoices/${invoice.id}/payments`, payment), 409);
  const open = { openingMinor: 10000, requestId: randomUUID() };
  const pairs = await Promise.all([billing("POST", "shifts", open), billing("POST", "shifts", open)]);
  [shift] = pairs.map((response) => expectStatus(response, 201));
  assert.equal(shift.id, pairs[1].body.id);
  expectStatus(await billing("POST", "shifts", { ...open, requestId: randomUUID() }), 409);
  expectStatus(await billing("POST", `shifts/${shift.id}/close`, { countedMinor: 10000 }, editor), 404);
  assert.equal(expectStatus(await billing("GET", "shifts", undefined, admin), 200).total, 1);
});

test("cash and manually referenced M-Pesa payments update the balance once", async () => {
  const path = `invoices/${invoice.id}/payments`;
  const cash = { revision: invoice.revision, amountMinor: 30000, method: "cash", requestId: randomUUID() };
  expectStatus(await billing("POST", path, { ...cash, amountMinor: 10.1 }), 400);
  expectStatus(await billing("POST", path, { ...cash, amountMinor: 100001 }), 409);
  const partial = await Promise.all([billing("POST", path, cash), billing("POST", path, cash)]);
  [cashReceipt] = partial.map((response) => expectStatus(response, 201));
  assert.equal(cashReceipt.id, partial[1].body.id);
  assert.match(cashReceipt.number, /^RCT-\d+$/);
  expectStatus(await billing("POST", path, { ...cash, amountMinor: 29999 }), 409);
  const current = await detail();
  assert.equal(current.status, "partially_paid");
  assert.equal(current.balanceMinor, 70000);
  const mobile = { revision: current.revision, amountMinor: 20000, method: "mpesa", requestId: randomUUID(), reference: "qa-ref-1048" };
  expectStatus(await billing("POST", path, { ...mobile, reference: undefined }), 400);
  expectStatus(await billing("POST", path, mobile), 201);
  invoice = await detail();
  assert.equal(invoice.balanceMinor, 50000);
  expectStatus(await billing("POST", path, { ...mobile, revision: invoice.revision, requestId: randomUUID(), reference: "QA-REF-1048" }), 409);
  assert.equal(invoice.payments.find(({ method }) => method === "mpesa").reference, "QA-REF-1048");
  await assert.rejects(db.query("UPDATE payment SET amount=1 WHERE payment_id=$1", [cashReceipt.id]), { code: "55000" });
});

test("a credit requires an independent administrator and reduces only the outstanding patient balance", async () => {
  const path = `invoices/${invoice.id}/credits`;
  const draft = { revision: invoice.revision, requestId: randomUUID(), amountMinor: 7500, reason: "Synthetic correction." };
  const entry = expectStatus(await billing("POST", path, draft), 201);
  assert.equal(expectStatus(await billing("POST", path, draft), 201).id, entry.id);
  assert.equal(expectStatus(await billing("GET", "invoices?status=credits", undefined, admin), 200).total, 1);
  const action = { action: "approve", reason: "Approved fixture credit." };
  expectStatus(await billing("PATCH", `${path}/${entry.id}`, action, cashier), 403);
  expectStatus(await billing("PATCH", `${path}/${entry.id}`, action, admin), 200);
  expectStatus(await billing("PATCH", `${path}/${entry.id}`, action, admin), 200);
  expectStatus(await billing("PATCH", `${path}/${entry.id}`, { ...action, action: "reject" }, admin), 409);
  invoice = await detail();
  assert.equal(invoice.totalMinor, 100000);
  assert.equal(invoice.paidMinor, 50000);
  assert.equal(invoice.creditedMinor, 7500);
  assert.equal(invoice.balanceMinor, 42500);
});

test("concurrent final payments cannot overpay, and cash close-out separates mobile receipts", async () => {
  const path = `invoices/${invoice.id}/payments`;
  const command = () => ({ revision: invoice.revision, method: "cash", amountMinor: 42500, requestId: randomUUID() });
  const results = await Promise.all([billing("POST", path, command()), billing("POST", path, command())]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409], JSON.stringify(results.map(({ body }) => body)));
  invoice = await detail();
  assert.equal(invoice.status, "paid");
  assert.equal(invoice.balanceMinor, 0);
  assert.equal(invoice.payments.length, 3);
  const closure = `shifts/${shift.id}/close`;
  expectStatus(await billing("POST", closure, { countedMinor: 82499 }), 409);
  const count = { countedMinor: 82499, note: "One cent discrepancy in the fixture." };
  const closed = expectStatus(await billing("POST", closure, count), 201);
  assert.equal(closed.cashMinor, 72500);
  assert.equal(closed.mpesaMinor, 20000);
  assert.equal(closed.expectedMinor, 82500);
  assert.equal(closed.differenceMinor, -1);
  expectStatus(await billing("POST", closure, count), 201);
  expectStatus(await billing("POST", closure, { countedMinor: 82500 }), 409);
  assert.equal(expectStatus(await billing("GET", "shifts/current"), 200).shift, null);
});

test("voiding preserves an unpaid invoice and permits a replacement", async () => {
  expectStatus(await billing("PATCH", `invoices/${invoice.id}`, { action: "void", revision: invoice.revision, reason: "Fixture" }), 409);
  const original = expectStatus(await billing("POST", "invoices", { visitId: spareVisit, requestId: randomUUID() }), 201);
  const cancelled = expectStatus(await billing("PATCH", `invoices/${original.id}`, {
    action: "void", revision: original.revision, reason: "Duplicate paperwork.",
  }), 200);
  assert.equal(cancelled.status, "void");
  assert.equal(cancelled.voidReason, "Duplicate paperwork.");
  const replacement = expectStatus(await billing("POST", "invoices", { visitId: spareVisit, requestId: randomUUID() }), 201);
  assert.notEqual(replacement.id, original.id);
  const { rows } = await db.query("SELECT action,details FROM audit_log WHERE patient_id=$1 AND action LIKE 'billing.%'", [activePatient.id]);
  assert.ok(rows.some(({ action }) => action === "billing.payment_recorded"));
  assert.ok(!JSON.stringify(rows).includes("Synthetic correction."));
});
