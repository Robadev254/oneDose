import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("pharmacy");
const { request } = harness;
const password = "Pharmacy-test-only-5948!";
const zone = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
});
const date = (days) => zone.format(new Date(Date.now() + days * 86400000));

let db;
let pharmacist;
let colleague;
let foreignPharmacist;
let registrar;
let doctor;
let nurse;
let admin;
let temporary;
let visitId;
let departmentId;
let patient;
let itemId;
let foreignItemId;
let visitOrder;
let prescriptionId;
let allergyIds;
let originalPrescription;
let earlyBatch;
let laterBatch;
let expiredBatch;
let quarantinedBatch;
let replayCommand;

async function signIn(role) {
  const response = await request("POST", "auth/login", { body: { username: `pharmacy_${role}`, password } });
  return { user: expectStatus(response, 200), cookie: authCookie(response) };
}

function pharmacy(method, route, body, actor = pharmacist, options = {}) {
  return request(method, `pharmacy/${route}`, { cookie: actor.cookie, body, ...options });
}

function prescription(method, suffix = "", body, actor, options) {
  return pharmacy(method, `prescriptions/${prescriptionId}${suffix}`, body, actor, options);
}

function ehr(method, suffix, body, actor = doctor, encounter = visitId) {
  return request(method, `ehr/visits/${encounter}/${suffix}`, { cookie: actor.cookie, body });
}

async function details(actor) {
  return expectStatus(await prescription("GET", "", undefined, actor), 200);
}

function verify(revision, reviewedAllergyIds = allergyIds, actor, allergiesReviewed = true) {
  return prescription("PATCH", "", { action: "verify", revision, reviewedAllergyIds, allergiesReviewed }, actor);
}

async function signPrescription(quantity = 5, encounter = visitId, reviewedAllergyIds = allergyIds) {
  return expectStatus(await ehr("POST", "orders", {
    kind: "drug", itemId, priority: 3, dose: "Synthetic dose", route: "Synthetic route",
    frequency: "Synthetic directions", quantity, allergiesReviewed: true,
    reviewedAllergyIds, requestId: randomUUID(),
  }, doctor, encounter), 201);
}

function handover(revision, batchId, quantity, overrides = {}) {
  return {
    revision, batchId, quantity, commandId: randomUUID(), mrn: patient.mrn,
    patientName: `${patient.firstName} ${patient.lastName}`, ...overrides,
  };
}

function receipt(batchNo, expiryDate, quantity, overrides = {}) {
  return { itemId, batchNo, expiryDate, quantity, commandId: randomUUID(), ...overrides };
}

before(async () => {
  db = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const passwordHash = await hashPassword(password);
      await database.query("INSERT INTO facility (code, name) VALUES ('PHARMACY-OTHER', 'Other Pharmacy Fixture')");
      await database.query(`
        INSERT INTO app_user (facility_id, role_id, username, password_hash, must_change_password)
        SELECT f.facility_id, r.role_id, 'pharmacy_' || a.username, $1, a.temporary
        FROM (VALUES
          ('DEMO','pharmacist','primary',false), ('DEMO','pharmacist','colleague',false),
          ('DEMO','doctor','doctor',false), ('DEMO','nurse','nurse',false), ('DEMO','registrar','registrar',false),
          ('DEMO','admin','admin',false), ('DEMO','pharmacist','temporary',true),
          ('PHARMACY-OTHER','pharmacist','foreign',false)
        ) AS a(facility, role, username, temporary)
        JOIN facility f ON f.code=a.facility JOIN role r ON r.code=a.role`, [passwordHash]);
      const { rows: [foreign] } = await database.query(`
        INSERT INTO item (facility_id, code, name, category, unit)
        SELECT facility_id,'FOREIGN-MED','Foreign stock item','drug','unit' FROM facility WHERE code='PHARMACY-OTHER'
        RETURNING item_id AS id`);
      foreignItemId = foreign.id;
    },
  });
  [pharmacist, colleague, foreignPharmacist, registrar, doctor, nurse, admin, temporary] = await Promise.all(
    ["primary", "colleague", "foreign", "registrar", "doctor", "nurse", "admin", "temporary"].map(signIn),
  );
  const { rows: [item] } = await db.query("SELECT item_id AS id FROM item WHERE code='DEMO-MED'");
  itemId = item.id;
  patient = expectStatus(await request("POST", "patients", {
    cookie: registrar.cookie,
    body: { firstName: "Linden", lastName: "Pharmacy Fixture", dob: "1992-04-16", sex: "unknown", identityStatus: "verified" },
  }), 201);
  const options = expectStatus(await request("GET", "scheduling/options", { cookie: registrar.cookie }), 200);
  const department = options.departments.find(({ type }) => type === "clinical");
  departmentId = department.id;
  ({ visitId } = expectStatus(await request("POST", "scheduling/walk-ins", {
    cookie: registrar.cookie, body: { patientId: patient.id, departmentId },
  }), 201));
  const allergy = expectStatus(await ehr("POST", "allergies", {
    substance: "First synthetic allergen", severity: "unknown",
  }, nurse), 201);
  allergyIds = [allergy.id];
  visitOrder = await signPrescription();
  prescriptionId = visitOrder.prescription.id;
  originalPrescription = await details();
});

after(harness.stop);

test("pharmacy endpoints require the pharmacist role and scope all lookups to the facility", async () => {
  expectStatus(await request("GET", "pharmacy/prescriptions"), 401);
  for (const actor of [doctor, registrar, admin, nurse, temporary]) {
    expectStatus(await pharmacy("GET", "prescriptions", undefined, actor), 403);
  }
  expectStatus(await prescription("GET", "", undefined, foreignPharmacist), 404);
  expectStatus(await prescription("GET", "/batches", undefined, foreignPharmacist), 404);
  expectStatus(await prescription("GET", "/dispenses", undefined, foreignPharmacist), 404);
  const rejected = await prescription("PATCH", "", {
    action: "verify", revision: originalPrescription.revision, allergiesReviewed: true, reviewedAllergyIds: allergyIds,
  }, pharmacist, { marker: false });
  expectStatus(rejected, 403);
  expectStatus(await pharmacy("GET", "prescriptions?status=unsupported"), 400);
  expectStatus(await pharmacy("GET", "stock?page=0"), 400);
});

test("the queue includes current signed prescriptions with the patient and prescriber", async () => {
  const response = await pharmacy("GET", `prescriptions?status=open&query=${patient.mrn}`);
  assert.equal(response.cacheControl, "no-store");
  const { prescriptions, total } = expectStatus(response, 200);
  assert.equal(total, 1);
  assert.equal(prescriptions[0].id, prescriptionId);
  assert.equal(prescriptions[0].status, "ordered");
  assert.equal(prescriptions[0].patient.dob, patient.dob);
  assert.equal(prescriptions[0].prescriber, doctor.user.username);
  assert.equal(prescriptions[0].remainingQuantity, 5);
  assert.deepEqual(originalPrescription.allergies.map(({ id }) => id), allergyIds);
  assert.equal(originalPrescription.verificationCurrent, false);

  const facility = pharmacist.user.facility.id;
  const { rows: [legacyOrder] } = await db.query(`
    INSERT INTO order_item (facility_id,visit_id,ordered_by_user,kind)
    VALUES ($1,$2,$3,'drug') RETURNING order_id AS id`, [facility, visitId, doctor.user.id]);
  const { rows: [legacyRx] } = await db.query(`
    INSERT INTO prescription (facility_id,order_id,item_id,dose,route,frequency,qty)
    VALUES ($1,$2,$3,'fixture','fixture','fixture',1) RETURNING rx_id AS id`, [facility, legacyOrder.id, itemId]);
  expectStatus(await pharmacy("GET", `prescriptions/${legacyRx.id}`), 404);
  assert.equal(expectStatus(await pharmacy("GET", "prescriptions?status=open"), 200).total, 1);
});

test("verification and hold/resume are versioned, auditable and reflected in Clinical EHR", async () => {
  const revision = originalPrescription.revision;
  expectStatus(await verify(revision, allergyIds, pharmacist, false), 400);
  expectStatus(await verify(revision, []), 409);
  const verified = expectStatus(await verify(revision), 200);
  assert.equal(verified.status, "verified");
  assert.equal(verified.verificationCurrent, true);
  assert.equal(verified.verifiedBy, pharmacist.user.username);
  expectStatus(await verify(revision, allergyIds, colleague), 409);
  expectStatus(await prescription("PATCH", "", { action: "hold", revision: verified.revision }), 400);
  const reason = "Confirm the synthetic directions with the prescriber.";
  const held = expectStatus(await prescription("PATCH", "", { action: "hold", revision: verified.revision, reason }), 200);
  assert.equal(held.status, "held");
  assert.equal(held.verificationCurrent, false);
  assert.ok(held.reviewHistory.some((record) => record.action === "hold" && record.reason === reason));
  const { orders } = expectStatus(await ehr("GET", "orders"), 200);
  assert.equal(orders.find(({ id }) => id === visitOrder.id).prescription.holdReason, reason);
  const resumed = expectStatus(await prescription("PATCH", "", {
    action: "resume", revision: held.revision, reason: "Synthetic directions confirmed.",
  }), 200);
  assert.equal(resumed.status, "ordered");
  assert.equal(resumed.verificationCurrent, false);
});

test("receipts and the ledger are facility-scoped and retrying a receipt writes once", async () => {
  expectStatus(await pharmacy("POST", "stock/receipts", receipt("INVALID-DATE", "2029-02-30", 2)), 400);
  expectStatus(await pharmacy("POST", "stock/receipts", receipt("INVALID-QTY", date(10), 1.0001)), 400);
  expectStatus(await pharmacy("POST", "stock/receipts", receipt("FOREIGN", date(10), 1, { itemId: foreignItemId })), 404);
  const received = receipt("PHARM-QA-EARLY", date(20), 3.25);
  const receipts = await Promise.all([pharmacy("POST", "stock/receipts", received), pharmacy("POST", "stock/receipts", received)]);
  const [first, second] = receipts.map((result) => expectStatus(result, 201));
  assert.equal(first.id, second.id);
  assert.equal(first.batch.quantity, 3.25);
  earlyBatch = first.batch;
  expectStatus(await pharmacy("POST", "stock/receipts", { ...received, quantity: 2 }), 409);
  laterBatch = expectStatus(await pharmacy("POST", "stock/receipts", receipt("PHARM-QA-LATE", date(35), 8)), 201).batch;
  const movements = expectStatus(await pharmacy("GET", `stock/batches/${earlyBatch.id}/movements`), 200);
  assert.deepEqual(movements.movements.map(({ type, quantityDelta }) => [type, quantityDelta]), [["receipt", 3.25]]);
  expectStatus(await pharmacy("GET", `stock/batches/${earlyBatch.id}/movements`, undefined, foreignPharmacist), 404);
  const { items } = expectStatus(await pharmacy("GET", "stock/items?query=DEMO-MED"), 200);
  assert.deepEqual(items.map(({ id }) => id), [itemId]);
});

test("only eligible batches appear for dispensing and they are sorted by expiry", async () => {
  const { rows } = await db.query(`
    INSERT INTO stock_batch (facility_id,item_id,batch_no,expiry_date,qty_on_hand,status)
    VALUES ($1,$2,'PHARM-QA-EXPIRED',$3,5,'available'),
      ($1,$2,'PHARM-QA-QUARANTINED',$4,5,'quarantined')
    RETURNING batch_id AS id,batch_no AS number`, [pharmacist.user.facility.id, itemId, date(-1), date(10)]);
  expiredBatch = rows.find(({ number }) => number === "PHARM-QA-EXPIRED").id;
  quarantinedBatch = rows.find(({ number }) => number === "PHARM-QA-QUARANTINED").id;
  const inventory = expectStatus(await pharmacy("GET", "stock?query=PHARM-QA"), 200);
  assert.equal(inventory.batches.find(({ id }) => id === expiredBatch).eligible, false);
  const { batches } = expectStatus(await prescription("GET", "/batches"), 200);
  assert.deepEqual(batches.slice(0, 2).map(({ id }) => id), [earlyBatch.id, laterBatch.id]);
  assert.ok(batches.every(({ eligible }) => eligible));
});

test("dispensing rejects unverified, stale, mismatched and ineligible handovers", async () => {
  let current = await details();
  expectStatus(await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 1)), 409);
  current = expectStatus(await verify(current.revision), 200);
  const invalidIdentity = await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 1, { mrn: "wrong-mrn" }));
  assert.ok([400, 409].includes(invalidIdentity.status), JSON.stringify(invalidIdentity.body));
  const invalidName = await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 1, { patientName: "Wrong patient" }));
  assert.ok([400, 409].includes(invalidName.status), JSON.stringify(invalidName.body));
  for (const batch of [expiredBatch, quarantinedBatch]) {
    expectStatus(await prescription("POST", "/dispenses", handover(current.revision, batch, 1)), 409);
  }
  await db.query("UPDATE item SET strength='Changed fixture strength' WHERE item_id=$1", [itemId]);
  try {
    assert.deepEqual(expectStatus(await prescription("GET", "/batches"), 200).batches, []);
    expectStatus(await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 1)), 409);
  } finally {
    await db.query("UPDATE item SET strength=NULL WHERE item_id=$1", [itemId]);
  }
  const addition = expectStatus(await ehr("POST", "allergies", { substance: "New synthetic allergen", severity: "unknown" }, nurse), 201);
  allergyIds = [...allergyIds, addition.id];
  assert.equal((await details()).verificationCurrent, false);
  expectStatus(await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 1)), 409);
  expectStatus(await verify(current.revision, allergyIds.slice(0, 1)), 409);
  assert.equal(expectStatus(await prescription("GET", "/dispenses"), 200).dispenses.length, 0);
});

test("a partial fill commits one debit, retains the remainder and replays without a second deduction", async () => {
  let current = await details();
  current = expectStatus(await verify(current.revision), 200);
  expectStatus(await prescription("POST", "/dispenses", handover(current.revision, earlyBatch.id, 3.5)), 409);
  replayCommand = handover(current.revision, earlyBatch.id, 2.125);
  const responses = await Promise.all([
    prescription("POST", "/dispenses", replayCommand),
    prescription("POST", "/dispenses", replayCommand),
  ]);
  const [first, second] = responses.map((result) => expectStatus(result, 201));
  assert.equal(first.id, second.id);
  assert.equal(first.status, "partially_dispensed");
  assert.equal(first.remainingQuantity, 2.875);
  expectStatus(await prescription("POST", "/dispenses", { ...replayCommand, quantity: 2 }), 409);
  current = await details();
  assert.equal(current.dispensedQuantity, 2.125);
  assert.equal(current.remainingQuantity, 2.875);
  const { orders } = expectStatus(await ehr("GET", "orders"), 200);
  const order = orders.find(({ id }) => id === visitOrder.id);
  assert.equal(order.status, "in_progress");
  assert.equal(order.prescription.dispensedQuantity, 2.125);
  const movements = expectStatus(await pharmacy("GET", `stock/batches/${earlyBatch.id}/movements`), 200);
  assert.deepEqual(movements.movements.map(({ type, quantityDelta }) => [type, quantityDelta]).sort(), [
    ["dispense", -2.125], ["receipt", 3.25],
  ]);
  const { rows: [batch] } = await db.query("SELECT qty_on_hand FROM stock_batch WHERE batch_id=$1", [earlyBatch.id]);
  assert.equal(Number(batch.qty_on_hand), 1.125);
});

test("concurrent final fills cannot oversupply or overdraw the lot", async () => {
  const current = await details();
  expectStatus(await prescription("POST", "/dispenses", handover(current.revision, laterBatch.id, 3)), 409);
  const results = await Promise.all([
    prescription("POST", "/dispenses", handover(current.revision, laterBatch.id, 2.875)),
    prescription("POST", "/dispenses", handover(current.revision, laterBatch.id, 2.875), colleague),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409], JSON.stringify(results.map(({ body }) => body)));
  const done = await details();
  assert.equal(done.status, "dispensed");
  assert.equal(done.remainingQuantity, 0);
  assert.equal(done.dispensedQuantity, 5);
  const { dispenses } = expectStatus(await prescription("GET", "/dispenses"), 200);
  assert.equal(dispenses.length, 2);
  assert.equal(dispenses.reduce((sum, item) => sum + item.quantity, 0), 5);
  const repeated = expectStatus(await prescription("POST", "/dispenses", replayCommand), 201);
  assert.equal(repeated.remainingQuantity, 2.875);
  const { rows: [stock] } = await db.query("SELECT qty_on_hand FROM stock_batch WHERE batch_id=$1", [laterBatch.id]);
  assert.equal(Number(stock.qty_on_hand), 5.125);
  const { orders } = expectStatus(await ehr("GET", "orders"), 200);
  assert.equal(orders.find(({ id }) => id === visitOrder.id).status, "dispensed");
  expectStatus(await ehr("PATCH", `orders/${visitOrder.id}`, { action: "cancel", reason: "Incorrect change." }), 409);
});

test("a doctor can cancel a pharmacy hold when there has been no handover", async () => {
  const newOrder = await signPrescription(3);
  const path = `prescriptions/${newOrder.prescription.id}`;
  const draft = expectStatus(await pharmacy("GET", path), 200);
  const held = expectStatus(await pharmacy("PATCH", path, {
    action: "hold", revision: draft.revision, reason: "Clarify the synthetic directions.",
  }), 200);
  assert.equal(held.status, "held");
  const cancelled = expectStatus(await ehr("PATCH", `orders/${newOrder.id}`, {
    action: "cancel", reason: "Ordered in error.",
  }), 200);
  assert.equal(cancelled.prescription.status, "stopped");
  const { prescriptions } = expectStatus(await pharmacy("GET", "prescriptions?status=open"), 200);
  assert.ok(!prescriptions.some(({ id }) => id === draft.id));
});

test("a newer prescription for a different product cannot inherit the original signature", async () => {
  const signed = await signPrescription(2);
  const facility = pharmacist.user.facility.id;
  const { rows: [item] } = await db.query(`
    INSERT INTO item (facility_id,code,name,category,unit) VALUES ($1,'PHARM-QA-SUBSTITUTE','Other synthetic product','drug','unit')
    RETURNING item_id AS id`, [facility]);
  const { rows: [revision] } = await db.query(`
    INSERT INTO prescription (facility_id,order_id,item_id,version,dose,route,frequency,qty)
    VALUES ($1,$2,$3,2,'fixture','fixture','fixture',2) RETURNING rx_id AS id`, [facility, signed.id, item.id]);
  for (const id of [signed.prescription.id, revision.id]) {
    expectStatus(await pharmacy("GET", `prescriptions/${id}`), 404);
  }
  const { prescriptions } = expectStatus(await pharmacy("GET", "prescriptions?status=open"), 200);
  assert.ok(!prescriptions.some(({ orderId }) => orderId === signed.id));
});

test("separate prescriptions compete safely for one lot after clinical completion", async () => {
  const otherPerson = expectStatus(await request("POST", "patients", {
    cookie: registrar.cookie,
    body: { firstName: "Aster", lastName: "Stock Fixture", dob: "1991-05-10", sex: "unknown", identityStatus: "verified" },
  }), 201);
  const secondVisit = expectStatus(await request("POST", "scheduling/walk-ins", {
    cookie: registrar.cookie, body: { patientId: otherPerson.id, departmentId },
  }), 201).visitId;
  const firstOrder = await signPrescription(1);
  const otherOrder = await signPrescription(1, secondVisit, []);
  const note = expectStatus(await ehr("POST", "notes", { soap: { assessment: "Fixture", plan: "Fixture" } }, doctor, secondVisit), 201);
  expectStatus(await ehr("POST", `notes/${note.id}/sign`, { revision: note.revision }, doctor, secondVisit), 200);
  expectStatus(await ehr("POST", "complete", undefined, doctor, secondVisit), 200);

  const { batch } = expectStatus(await pharmacy("POST", "stock/receipts", receipt("PHARM-QA-SHARED", date(25), 1.5)), 201);
  const targets = [
    { path: `prescriptions/${firstOrder.prescription.id}`, person: patient, ids: allergyIds },
    { path: `prescriptions/${otherOrder.prescription.id}`, person: otherPerson, ids: [] },
  ];
  const verified = await Promise.all(targets.map(async ({ path, ids, person }) => {
    const details = expectStatus(await pharmacy("GET", path), 200);
    const reviewed = expectStatus(await pharmacy("PATCH", path, {
      action: "verify", revision: details.revision, allergiesReviewed: true, reviewedAllergyIds: ids,
    }), 200);
    return { path, body: handover(reviewed.revision, batch.id, 1, {
      mrn: person.mrn, patientName: `${person.firstName} ${person.lastName}`,
    }) };
  }));
  const outcomes = await Promise.all(verified.map(({ path, body }) => pharmacy("POST", `${path}/dispenses`, body)));
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [201, 409], JSON.stringify(outcomes.map(({ body }) => body)));
  const { rows: [stock] } = await db.query("SELECT qty_on_hand FROM stock_batch WHERE batch_id=$1", [batch.id]);
  assert.equal(Number(stock.qty_on_hand), .5);
});

test("rerunning the demo seed preserves the balance and ledger of a dispensed lot", async () => {
  const order = await signPrescription(1);
  const path = `prescriptions/${order.prescription.id}`;
  const created = expectStatus(await pharmacy("GET", path), 200);
  const reviewed = expectStatus(await pharmacy("PATCH", path, {
    action: "verify", revision: created.revision, allergiesReviewed: true, reviewedAllergyIds: allergyIds,
  }), 200);
  const { batches } = expectStatus(await pharmacy("GET", `${path}/batches`), 200);
  const demoBatch = batches.find(({ batchNo }) => batchNo === "DEMO-LOT-A");
  assert.ok(demoBatch);
  expectStatus(await pharmacy("POST", `${path}/dispenses`, handover(reviewed.revision, demoBatch.id, 1)), 201);
  await harness.databaseCommand("seed");
  const { rows: [state] } = await db.query(`
    SELECT b.qty_on_hand::float8 AS quantity,
      (SELECT count(*)::int FROM stock_movement m WHERE m.batch_id=b.batch_id AND m.type='receipt') AS receipts
    FROM stock_batch b WHERE b.batch_id=$1`, [demoBatch.id]);
  assert.deepEqual(state, { quantity: demoBatch.quantity - 1, receipts: 1 });
});

test("audit events identify clinical actors without copying private clinical text", async () => {
  const result = expectStatus(await request("GET", `identity/audit?patientId=${patient.id}`, { cookie: admin.cookie }), 200);
  assert.ok(result.entries.some(({ action, userId }) => action.startsWith("pharmacy.") && userId === pharmacist.user.id));
  const { rows } = await db.query("SELECT details FROM audit_log WHERE patient_id=$1 AND action LIKE 'pharmacy.%'", [patient.id]);
  const encoded = JSON.stringify(rows);
  for (const narrative of ["Synthetic dose", "Confirm the synthetic directions", "New synthetic allergen", patient.firstName]) {
    assert.ok(!encoded.includes(narrative));
  }
});
