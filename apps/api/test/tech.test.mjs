import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("tech");
const { request } = harness;
const password = "Tech-tests-only-9034!";
const users = {};
const path = "tech-services/tickets";
const accounts = [
  ["reporter", "doctor", "DEMO", false], ["colleague", "nurse", "DEMO", false],
  ["tech", "tech", "DEMO", false], ["cover", "tech", "DEMO", false], ["admin", "admin", "DEMO", false],
  ["patient", "patient", "DEMO", false], ["temporary", "tech", "DEMO", true],
  ["foreign", "tech", "TECH-OTHER", false], ["foreignAdmin", "admin", "TECH-OTHER", false],
];
let db;
let ticket;
let blocked;
let claimedBy;
const requestId = randomUUID();
const errorReference = randomUUID();
const original = {
  title: "Printer does not respond",
  description: "Selected Print at the workstation. Expected a printed copy. No job appeared.",
  area: "device",
  impact: "routine",
  errorReference,
  requestId,
};

function call(method, route, actor, body, options) {
  return request(method, route, { cookie: users[actor]?.cookie, body, ...options });
}
function change(id, actor, body, options) {
  return call("PATCH", `${path}/${id}`, actor, body, options);
}
function action(action, revision, fields = {}) {
  return { action, revision, commandId: randomUUID(), ...fields };
}

before(async () => {
  db = await harness.start({
    restrictedRuntime: true,
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      await database.query("INSERT INTO facility (code,name) VALUES ('TECH-OTHER','Foreign support fixture')");
      await database.query(`
        INSERT INTO app_user (facility_id,role_id,username,password_hash,must_change_password)
        SELECT f.facility_id,r.role_id,'tech_test_' || a.username,$2,a.temporary
        FROM jsonb_to_recordset($1::jsonb) AS a(username text,role text,facility text,temporary boolean)
        JOIN facility f ON f.code=a.facility JOIN role r ON r.code=a.role
      `, [JSON.stringify(accounts.map(([username, role, facility, temporary]) => ({ username, role, facility, temporary }))),
        await hashPassword(password)]);
    },
  });
  for (const [actor] of accounts) {
    const response = await request("POST", "auth/login", { body: { username: `tech_test_${actor}`, password } });
    if (actor === "patient") {
      expectStatus(response, 401);
      continue;
    }
    users[actor] = { user: expectStatus(response, 200), cookie: authCookie(response) };
  }
});
after(() => harness.stop());

test("every API response has a server-generated reference, including an unavailable response", async () => {
  const spoof = randomUUID();
  const first = expectStatus(await request("GET", "health", { headers: { "X-Request-ID": spoof } }), 200);
  assert.equal(first.status, "ok");
  const response = await request("GET", "health", { headers: { "X-Request-ID": spoof } });
  const reference = response.headers.get("x-request-id");
  assert.match(reference, /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/);
  assert.notEqual(reference, spoof);
  const { rows: [migration] } = await db.query("SELECT * FROM schema_migration ORDER BY name DESC LIMIT 1");
  try {
    await db.query("DELETE FROM schema_migration WHERE name=$1", [migration.name]);
    const failed = await request("GET", "ready");
    expectStatus(failed, 503);
    assert.match(failed.headers.get("x-request-id"), /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/);
    assert.notEqual(failed.headers.get("x-request-id"), reference);
    assert.equal(failed.cacheControl, "no-store");
  } finally {
    await db.query("INSERT INTO schema_migration (name,checksum,applied_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [migration.name, migration.checksum, migration.applied_at]);
  }
});

test("staff reports require a session, an allowed origin, and supported fields", async () => {
  expectStatus(await call("POST", path, undefined, original), 401);
  expectStatus(await call("POST", path, "temporary", original), 403);
  expectStatus(await call("POST", path, "reporter", original, { marker: false }), 403);
  expectStatus(await call("POST", path, "reporter", original, { requestOrigin: "https://other.example.test" }), 403);
  expectStatus(await call("POST", path, "reporter", { ...original, errorReference: "not-a-reference" }), 400);
  expectStatus(await call("POST", path, "reporter", { ...original, description: " " }), 400);
  expectStatus(await call("POST", path, "reporter", { ...original, url: "/clinical-record" }), 400);
  expectStatus(await call("GET", "ehr/visits", "tech"), 403);
});

test("report submission is idempotent and staff, administrator and tech access is scoped", async () => {
  const submissions = await Promise.all([call("POST", path, "reporter", original), call("POST", path, "reporter", original)]);
  const [first, repeat] = submissions.map((response) => expectStatus(response, 201));
  assert.deepEqual(first, repeat);
  assert.match(first.reference, /^TS-\d+$/);
  ticket = first.id;
  expectStatus(await call("POST", path, "reporter", { ...original, title: "A different problem" }), 409);
  expectStatus(await call("GET", `${path}?scope=queue`, "reporter"), 403);
  expectStatus(await call("GET", `${path}/${ticket}`, "colleague"), 404);
  expectStatus(await call("GET", `${path}/${ticket}`, "foreign"), 404);
  expectStatus(await change(ticket, "foreign", action("claim", 1)), 404);
  expectStatus(await change(ticket, "reporter", action("claim", 1)), 403);
  expectStatus(await call("GET", `${path}/${ticket}`, "admin"), 200);
  const mine = expectStatus(await call("GET", path, "reporter"), 200);
  assert.deepEqual(mine.tickets.map(({ id }) => id), [ticket]);
  assert.ok(!Object.hasOwn(mine.tickets[0], "description"));
  assert.equal(expectStatus(await call("GET", `${path}?scope=queue`, "foreign"), 200).total, 0);
  const detail = expectStatus(await call("GET", `${path}/${ticket}`, "tech"), 200);
  assert.equal(detail.ticket.errorReference, original.errorReference);
  assert.equal(detail.ticket.description, original.description);
  assert.deepEqual(detail.events, []);
});

test("queue prioritizes blocked work and can search by support or error reference", async () => {
  blocked = expectStatus(await call("POST", path, "colleague", {
    ...original, requestId: randomUUID(), title: "Entire workstation disconnected", impact: "blocked", errorReference: null,
  }), 201).id;
  const queue = expectStatus(await call("GET", `${path}?scope=queue`, "tech"), 200);
  assert.deepEqual(queue.tickets.map(({ id }) => id), [blocked, ticket]);
  const found = expectStatus(await call("GET", `${path}?scope=queue&query=${errorReference}`, "admin"), 200);
  assert.deepEqual(found.tickets.map(({ id }) => id), [ticket]);
  const byTicket = expectStatus(await call("GET", `${path}?scope=queue&query=${found.tickets[0].reference}`, "tech"), 200);
  assert.deepEqual(byTicket.tickets.map(({ id }) => id), [ticket]);
  const page = expectStatus(await call("GET", `${path}?scope=queue&page=2`, "tech"), 200);
  assert.equal(page.total, 2);
  assert.deepEqual(page.tickets, []);
});

test("concurrent claims elect one owner and stale writes cannot overwrite the ticket", async () => {
  const claims = await Promise.all(["tech", "cover"].map((actor) => change(ticket, actor, action("claim", 1))));
  assert.deepEqual(claims.map(({ status }) => status).sort(), [200, 409]);
  claimedBy = claims[0].status === 200 ? "tech" : "cover";
  const nonOwner = claimedBy === "tech" ? "cover" : "tech";
  const queue = expectStatus(await call("GET", `${path}?scope=assigned`, claimedBy), 200);
  assert.equal(queue.tickets[0].id, ticket);
  expectStatus(await change(ticket, nonOwner, action("resolve", 2, { message: "Unassigned fix" })), 403);
  expectStatus(await change(ticket, "reporter", action("comment", 1, { message: "Stale update" })), 409);
  expectStatus(await change(ticket, "reporter", action("close", 2)), 409);
  const update = action("comment", 2, { message: "<b>Literal support text</b>" });
  expectStatus(await change(ticket, "reporter", update), 200);
  expectStatus(await change(ticket, "reporter", update), 200);
  expectStatus(await change(ticket, "reporter", { ...update, message: "Different message" }), 409);
  const detail = expectStatus(await call("GET", `${path}/${ticket}`, "reporter"), 200);
  assert.deepEqual(detail.events.map(({ action, message }) => [action, message]), [["comment", update.message], ["claim", null]]);
});

test("authorized staff can resolve, confirm closure, reopen and return work to the queue", async () => {
  expectStatus(await change(ticket, claimedBy, action("resolve", 3)), 400);
  expectStatus(await change(ticket, claimedBy, action("resolve", 3, { message: "Corrected the synthetic print queue." })), 200);
  expectStatus(await change(ticket, "reporter", action("close", 4)), 200);
  expectStatus(await change(ticket, "reporter", action("comment", 5, { message: "Closed topic." })), 409);
  expectStatus(await change(ticket, "reporter", action("reopen", 5, { message: "The synthetic issue recurred." })), 200);
  expectStatus(await change(ticket, "admin", action("claim", 6)), 200);
  expectStatus(await change(ticket, "tech", action("release", 7)), 200);
  const detail = expectStatus(await call("GET", `${path}/${ticket}`, "reporter"), 200);
  assert.equal(detail.ticket.status, "open");
  assert.equal(detail.ticket.assigneeId, null);
  assert.equal(detail.ticket.revision, 8);
  assert.deepEqual(detail.events.map(({ action }) => action), ["release", "claim", "reopen", "close", "resolve", "comment", "claim"]);
});

test("general audit keeps actor and action without report text or diagnostic references", async () => {
  const { rows } = await db.query(`
    SELECT action, user_id, patient_id, details FROM audit_log
    WHERE entity='tech_ticket' AND entity_id=$1 ORDER BY log_id
  `, [ticket]);
  assert.equal(rows[0].action, "tech_services.reported");
  assert.equal(rows.filter(({ action }) => action === "tech_services.comment").length, 1);
  assert.equal(rows.filter(({ action }) => action === "tech_services.reported").length, 1);
  assert.ok(rows.every(({ user_id, patient_id, details }) => user_id && patient_id === null && Object.keys(details).length === 0));
});

test("attention distinguishes unclaimed tickets from assigned work within the actor's support scope", async () => {
  const attention = `${path}/attention`;
  expectStatus(await call("GET", attention), 401);
  expectStatus(await call("GET", attention, "temporary"), 403);
  const count = async (actor, total, unclaimed) =>
    assert.deepEqual(expectStatus(await call("GET", attention, actor), 200), { total, unclaimed });
  await count("foreign", 0, 0);
  await count("reporter", 1, 1);
  await count("colleague", 1, 1);
  await count("admin", 2, 2);
  expectStatus(await change(ticket, "tech", action("claim", 8)), 200);
  await count("reporter", 1, 0);
  await count("tech", 2, 1);
  const queue = expectStatus(await call("GET", `${path}?scope=queue&status=unclaimed`, "tech"), 200);
  assert.deepEqual(queue.tickets.map(({ id }) => id), [blocked]);
  const mine = expectStatus(await call("GET", `${path}?status=unclaimed`, "reporter"), 200);
  assert.equal(mine.total, 0);
  expectStatus(await change(blocked, "tech", action("claim", 1)), 200);
  await count("tech", 2, 0);
  expectStatus(await change(blocked, "tech", action("release", 2)), 200);
  await count("tech", 2, 1);
  expectStatus(await change(ticket, "tech", action("resolve", 9, { message: "Restored the training printer." })), 200);
  await count("reporter", 0, 0);
  await count("tech", 1, 1);
  expectStatus(await change(ticket, "reporter", action("close", 10)), 200);
  await count("reporter", 0, 0);
  expectStatus(await change(ticket, "reporter", action("reopen", 11, { message: "The issue came back." })), 200);
  await count("reporter", 1, 1);
});

test("demo workspaces are populated, facility scoped, and preserve progress on reseed", async () => {
  const portal = "portal/preview";
  const notifications = "notifications";
  assert.deepEqual(expectStatus(await call("GET", portal, "admin"), 200), { snapshot: null });
  await harness.databaseCommand("seed-workflows");
  expectStatus(await call("GET", notifications), 401);
  expectStatus(await call("GET", notifications, "reporter"), 403);
  expectStatus(await call("GET", `${notifications}?status=unknown`, "admin"), 400);
  const deliveries = expectStatus(await call("GET", notifications, "admin"), 200);
  assert.equal(deliveries.total, 4);
  assert.ok(deliveries.items.every((delivery) => !Object.hasOwn(delivery, "userId")));
  const failed = expectStatus(await call("GET", `${notifications}?status=failed`, "admin"), 200);
  assert.deepEqual(failed.items.map(({ status }) => status), ["failed"]);
  assert.equal(expectStatus(await call("GET", notifications, "foreignAdmin"), 200).total, 0);
  expectStatus(await call("GET", portal, "tech"), 403);
  assert.deepEqual(expectStatus(await call("GET", portal, "foreignAdmin"), 200), { snapshot: null });
  const { snapshot } = expectStatus(await call("GET", portal, "admin"), 200);
  assert.equal(snapshot.patient.reference, "DEMO-CASE-07");
  assert.ok([snapshot.appointments, snapshot.results, snapshot.invoices].every((items) => items.length === 1));

  const { tickets } = expectStatus(await call("GET", `${path}?scope=queue&query=Training+label+printer`, "admin"), 200);
  const [seededTicket] = tickets;
  expectStatus(await change(seededTicket.id, "admin", action("claim", 1)), 200);
  await harness.databaseCommand("seed-workflows");
  const preserved = expectStatus(await call("GET", `${path}/${seededTicket.id}`, "admin"), 200);
  assert.equal(preserved.ticket.status, "in_progress");
  assert.deepEqual(expectStatus(await call("GET", notifications, "admin"), 200), deliveries);
  assert.deepEqual(expectStatus(await call("GET", portal, "admin"), 200).snapshot, snapshot);
});
