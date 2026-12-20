import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("ehr");
const { request } = harness;
const password = "Ehr-test-only-5273!";
const soap = {
  subjective: "Synthetic subjective narrative.",
  objective: "Synthetic examination narrative.",
  assessment: "Synthetic assessment narrative.",
  plan: "Synthetic follow-up narrative.",
};
let db;
let registrar;
let doctor;
let nurse;
let colleague;
let admin;
let temporary;
let foreignDoctor;
let person;
let visitId;
let foreignVisit;
let historyVisit;
let legacyNote;
let staffIds;
let activeAllergy;
let labItem;
let imagingItem;
let drugItem;
let foreignItem;
let medicalDraft;
let nurseDraft;
let signedNote;
let labOrder;
let imagingOrder;
let medicationOrder;

async function signIn(username) {
  const response = await request("POST", "auth/login", { body: { username, password } });
  return { user: expectStatus(response, 200), cookie: authCookie(response) };
}

function ehr(method, path, body, actor = doctor, options = {}) {
  return request(method, `ehr/${path}`, { body, cookie: actor.cookie, ...options });
}

function visit(method, suffix = "", body, actor, options) {
  return ehr(method, `visits/${visitId}${suffix}`, body, actor, options);
}

function chart(actor) {
  return visit("GET", "", undefined, actor).then((response) => expectStatus(response, 200));
}

async function register(name, actor) {
  return expectStatus(await request("POST", "patients", {
    cookie: actor.cookie,
    body: { firstName: name, lastName: "EHR Fixture", dob: "1990-05-11", sex: "unknown", identityStatus: "verified" },
  }), 201);
}

async function checkIn(record, actor) {
  const { departments } = expectStatus(await request("GET", "scheduling/options", { cookie: actor.cookie }), 200);
  const department = departments.find(({ type }) => type === "clinical");
  return expectStatus(await request("POST", "scheduling/walk-ins", {
    cookie: actor.cookie, body: { patientId: record.id, departmentId: department.id },
  }), 201);
}

before(async () => {
  db = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const credentials = await hashPassword(password);
      await database.query("INSERT INTO facility (code, name) VALUES ('EHR-OTHER', 'EHR Fixture Clinic')");
      await database.query(`INSERT INTO department (facility_id, name, type)
        SELECT facility_id, 'Other outpatient', 'clinical' FROM facility WHERE code='EHR-OTHER'`);
      await database.query(`INSERT INTO app_user (facility_id, role_id, username, password_hash, must_change_password)
        SELECT f.facility_id, r.role_id, a.username, $1, a.temporary
        FROM (VALUES
          ('DEMO','registrar','ehr_registrar',false), ('DEMO','doctor','ehr_doctor',false),
          ('DEMO','doctor','ehr_colleague',false), ('DEMO','nurse','ehr_nurse',false),
          ('DEMO','admin','ehr_admin',false), ('DEMO','doctor','ehr_temporary',true),
          ('DEMO','lab','ehr_fixture_entry',false), ('DEMO','lab','ehr_fixture_reviewer',false),
          ('EHR-OTHER','doctor','ehr_foreign_doctor',false), ('EHR-OTHER','registrar','ehr_foreign_registrar',false)
        ) AS a(facility, role, username, temporary)
        JOIN facility f ON f.code=a.facility JOIN role r ON r.code=a.role`, [credentials]);
      const { rows: providers } = await database.query(`INSERT INTO staff (facility_id,user_id,department_id,display_name,cadre)
        SELECT u.facility_id,u.user_id,d.department_id,u.username::text,'Fixture clinician'
        FROM app_user u JOIN department d USING (facility_id) WHERE d.name='Laboratory'
        AND u.username IN ('ehr_fixture_entry','ehr_fixture_reviewer')
        ORDER BY u.username RETURNING staff_id AS id`);
      staffIds = providers.map(({ id }) => id);
      const { rows: services } = await database.query(`INSERT INTO service_catalogue (facility_id,code,name,kind)
        SELECT f.facility_id, a.code, a.name, a.kind
        FROM (VALUES
          ('DEMO','TEST-LAB-01','Lab fixture test','lab'),
          ('DEMO','TEST-IMG-01','Imaging fixture study','imaging'),
          ('EHR-OTHER','TEST-LAB-OTHER','Foreign lab fixture','lab')
        ) AS a(facility,code,name,kind) JOIN facility f ON f.code=a.facility
        RETURNING service_id AS id, code`);
      labItem = services.find(({ code }) => code === "TEST-LAB-01").id;
      imagingItem = services.find(({ code }) => code === "TEST-IMG-01").id;
      foreignItem = services.find(({ code }) => code === "TEST-LAB-OTHER").id;
      const { rows: [drug] } = await database.query(`INSERT INTO item (facility_id,code,name,category,unit)
        SELECT facility_id,'TEST-RX-01','Medication fixture','drug','unit' FROM facility WHERE code='DEMO'
        RETURNING item_id AS id`);
      drugItem = drug.id;
    },
  });
  let foreignRegistrar;
  [doctor, colleague, nurse, registrar, admin, temporary, foreignDoctor, foreignRegistrar] = await Promise.all(
    ["doctor", "colleague", "nurse", "registrar", "admin", "temporary", "foreign_doctor", "foreign_registrar"]
      .map((name) => signIn(`ehr_${name}`)),
  );
  person = await register("Juniper", registrar);
  ({ visitId } = await checkIn(person, registrar));
  foreignVisit = (await checkIn(await register("Foreign", foreignRegistrar), foreignRegistrar)).visitId;
  const { rows: [prior] } = await db.query(`
    INSERT INTO visit (facility_id,patient_id,visit_no,type,status,opened_at,closed_at)
    VALUES ($1,$2,'VIS-PREVIOUS','opd','closed',now()-interval '2 days',now()-interval '1 day')
    RETURNING visit_id AS id`, [doctor.user.facility.id, person.id]);
  historyVisit = prior.id;
  const { rows: [oldNote] } = await db.query(`
    INSERT INTO encounter_note (facility_id,visit_id,staff_id,soap,signed_at)
    VALUES ($1,$2,$3,$4,now()) RETURNING note_id AS id`, [doctor.user.facility.id, historyVisit, staffIds[0], soap]);
  legacyNote = oldNote.id;
});

after(harness.stop);

test("clinical access uses role, facility, password state and request origin", async () => {
  expectStatus(await request("GET", "ehr/visits"), 401);
  for (const actor of [registrar, admin, temporary]) expectStatus(await ehr("GET", "visits", undefined, actor), 403);
  expectStatus(await ehr("GET", `visits/${foreignVisit}`), 404);
  expectStatus(await visit("GET", "", undefined, foreignDoctor), 404);
  expectStatus(await visit("POST", "/vitals", { heartRate: 72 }, nurse, { marker: false }), 403);
  expectStatus(await visit("POST", "/vitals", { heartRate: 72 }, nurse, { requestOrigin: "https://wrong-origin.invalid" }), 403);
  expectStatus(await ehr("GET", "visits?page=0"), 400);
  expectStatus(await ehr("GET", "visits?status=unsupported"), 400);
});

test("check-in feeds an identifiable clinical worklist and links prior clinical records", async () => {
  const worklist = await ehr("GET", `visits?query=${person.mrn}&status=open`, undefined, nurse);
  assert.equal(worklist.cacheControl, "no-store");
  const { visits: [summary], total } = expectStatus(worklist, 200);
  assert.equal(total, 1);
  assert.equal(summary.id, visitId);
  assert.equal(summary.patient.id, person.id);
  assert.equal(summary.patient.firstName, "Juniper");
  assert.equal(summary.patient.dob, "1990-05-11");
  assert.ok(summary.departmentName);
  const current = await chart(nurse);
  assert.ok(current.history.some(({ id }) => id === historyVisit));
  const prior = expectStatus(await ehr("GET", `visits/${historyVisit}`, undefined, nurse), 200);
  assert.ok(prior.notes.some(({ id, signedAt, authorName }) => id === legacyNote && signedAt && authorName));
  assert.equal(expectStatus(await ehr("GET", "visits?query=Foreign&status=all"), 200).total, 0);
});

test("vitals require supported values and preserve nurse, units and timestamp", async () => {
  for (const body of [{}, { spo2: 101 }, { heartRate: "72" }, { weightKg: -12 }, { takenAt: "invalid", heartRate: 72 }]) {
    expectStatus(await visit("POST", "/vitals", body, nurse), 400);
  }
  const input = { heartRate: 72, tempC: 36.7, spo2: 97.5, systolic: 119, diastolic: 76, weightKg: 56.125 };
  const result = expectStatus(await visit("POST", "/vitals", input, nurse), 201);
  assert.equal(result.recordedById, nurse.user.id);
  assert.ok(Number.isFinite(Date.parse(result.takenAt)));
  assert.equal(result.respRate, null);
  for (const [key, value] of Object.entries(input)) assert.equal(result[key], value);
  assert.deepEqual((await chart()).vitals[0], result);
});

test("allergy corrections retain a visible history across visits", async () => {
  const mistaken = expectStatus(await visit("POST", "/allergies", {
    substance: "Fixture allergen A", reaction: "Synthetic reaction", severity: "unknown",
  }, nurse), 201);
  expectStatus(await visit("PATCH", `/allergies/${mistaken.id}`, { status: "entered_in_error" }), 400);
  const corrected = expectStatus(await visit("PATCH", `/allergies/${mistaken.id}`, {
    status: "entered_in_error", reason: "Entered on the chart in error.",
  }), 200);
  assert.equal(corrected.status, "entered_in_error");
  activeAllergy = expectStatus(await visit("POST", "/allergies", {
    substance: "Fixture allergen B", severity: "unknown",
  }, nurse), 201);
  assert.equal(activeAllergy.recordedById, nurse.user.id);
  const otherChart = expectStatus(await ehr("GET", `visits/${historyVisit}`), 200);
  assert.ok(otherChart.allergies.some(({ id, status }) => id === activeAllergy.id && status === "active"));
  assert.ok(otherChart.allergies.some(({ id, status }) => id === mistaken.id && status === "entered_in_error"));
});

test("only the author sees and edits a draft, using optimistic revisions", async () => {
  medicalDraft = expectStatus(await visit("POST", "/notes", { soap }), 201);
  assert.equal(medicalDraft.kind, "soap");
  assert.equal(medicalDraft.authorId, doctor.user.id);
  assert.equal(medicalDraft.signedAt, null);
  assert.ok(!(await chart(nurse)).notes.some(({ id }) => id === medicalDraft.id));
  assert.ok(!(await chart(colleague)).notes.some(({ id }) => id === medicalDraft.id));
  const path = `/notes/${medicalDraft.id}`;
  const unauthorized = await visit("PATCH", path, { revision: medicalDraft.revision, soap }, colleague);
  assert.ok([403, 404].includes(unauthorized.status), JSON.stringify(unauthorized.body));
  const results = await Promise.all(["Updated synthetic plan.", "Concurrent synthetic plan."].map((plan) =>
    visit("PATCH", path, { revision: medicalDraft.revision, soap: { ...soap, plan } })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
  const edited = results.find(({ status }) => status === 200).body;
  expectStatus(await visit("PATCH", path, { revision: medicalDraft.revision, soap }), 409);
  medicalDraft = edited;
  nurseDraft = expectStatus(await visit("POST", "/notes", { soap }, nurse), 201);
  assert.equal(nurseDraft.kind, "nursing");
});

test("signed records cannot be rewritten and append-only amendments retain the original", async () => {
  expectStatus(await visit("POST", "/complete", undefined, nurse), 403);
  expectStatus(await visit("POST", "/complete"), 409);
  const path = `/notes/${medicalDraft.id}`;
  signedNote = expectStatus(await visit("POST", `${path}/sign`, { revision: medicalDraft.revision }), 200);
  assert.ok(signedNote.signedAt);
  assert.deepEqual(signedNote.soap, medicalDraft.soap);
  expectStatus(await visit("PATCH", path, { revision: signedNote.revision, soap }), 409);
  expectStatus(await visit("DELETE", path, { revision: signedNote.revision }), 409);
  await assert.rejects(db.query("UPDATE encounter_note SET soap='{}' WHERE note_id=$1", [signedNote.id]), { code: "55000" });
  const amendment = expectStatus(await visit("POST", `${path}/amend`, {
    reason: "Update a detail.", addendum: "Synthetic addendum narrative.",
  }), 201);
  assert.equal(amendment.noteKey, signedNote.noteKey);
  assert.equal(amendment.version, signedNote.version + 1);
  assert.equal(amendment.addendum, "Synthetic addendum narrative.");
  assert.ok(amendment.signedAt);
  expectStatus(await visit("POST", `${path}/amend`, { reason: "Stale note.", addendum: "Another correction." }), 409);
  const visible = (await chart(nurse)).notes;
  assert.deepEqual(visible.find(({ id }) => id === signedNote.id).soap, medicalDraft.soap);
  assert.ok(visible.some(({ id }) => id === amendment.id));
});

test("an unsigned draft can be discarded by its author and leaves an audit event", async () => {
  const draft = expectStatus(await visit("POST", "/notes", { soap }, nurse), 201);
  const path = `/notes/${draft.id}`;
  expectStatus(await visit("DELETE", path, { revision: draft.revision }), 404);
  expectStatus(await visit("DELETE", path, { revision: draft.revision }, nurse), 204);
  assert.ok(!(await chart(nurse)).notes.some(({ id }) => id === draft.id));
  const { rows: [audit] } = await db.query("SELECT user_id FROM audit_log WHERE action='ehr.note_discarded' AND entity_id=$1", [draft.id]);
  assert.equal(audit.user_id, nurse.user.id);
});

test("doctors sign facility catalogue orders and safely retry duplicate submissions", async () => {
  const catalogue = expectStatus(await ehr("GET", "order-catalogue?kind=lab&query=TEST-LAB-01", undefined, nurse), 200);
  assert.deepEqual(catalogue.items.map(({ id }) => id), [labItem]);
  expectStatus(await visit("POST", "/orders", { kind: "lab", serviceId: labItem, priority: 3 }, nurse), 403);
  expectStatus(await visit("POST", "/orders", { kind: "lab", serviceId: foreignItem, priority: 3 }), 404);
  const command = { kind: "lab", serviceId: labItem, priority: 3, requestId: randomUUID() };
  const attempts = await Promise.all([visit("POST", "/orders", command), visit("POST", "/orders", command)]);
  [labOrder] = attempts.map((response) => expectStatus(response, 201));
  assert.equal(attempts[1].body.id, labOrder.id);
  assert.ok(labOrder.signedAt);
  assert.equal(labOrder.prescription, null);
  expectStatus(await visit("POST", "/orders", { ...command, priority: 2 }), 409);
  imagingOrder = expectStatus(await visit("POST", "/orders", {
    kind: "imaging", serviceId: imagingItem, priority: 2, requestId: randomUUID(),
  }), 201);
  const { orders } = expectStatus(await visit("GET", "/orders", undefined, nurse), 200);
  assert.equal(orders.filter(({ id }) => id === labOrder.id).length, 1);
  assert.ok(orders.some(({ id }) => id === imagingOrder.id));
});

test("a prescription is atomic and requires review of the current allergy list", async () => {
  const input = {
    kind: "drug", itemId: drugItem, priority: 3, dose: "Synthetic dose",
    route: "Synthetic route", frequency: "Synthetic directions", quantity: 4, durationDays: 2,
    allergiesReviewed: true, reviewedAllergyIds: [activeAllergy.id], requestId: randomUUID(),
  };
  expectStatus(await visit("POST", "/orders", { ...input, allergiesReviewed: false }), 400);
  expectStatus(await visit("POST", "/orders", { ...input, reviewedAllergyIds: [] }), 409);
  medicationOrder = expectStatus(await visit("POST", "/orders", input), 201);
  assert.equal(medicationOrder.prescription.itemId, drugItem);
  assert.equal(Number(medicationOrder.prescription.quantity), 4);
  const { orders } = expectStatus(await visit("GET", "/orders"), 200);
  assert.equal(orders.filter(({ kind }) => kind === "drug").length, 1);
  assert.equal(orders.find(({ id }) => id === medicationOrder.id).prescription.dose, input.dose);
});

test("results show the latest verified lab version and signed imaging reports only", async () => {
  const facility = doctor.user.facility.id;
  const { rows: [analyte] } = await db.query(`
    INSERT INTO lab_analyte (facility_id,code,name,unit) VALUES ($1,'EHR-ANALYTE','Synthetic observation','unit')
    RETURNING analyte_id AS id`, [facility]);
  const { rows: [sample] } = await db.query(`
    INSERT INTO specimen (facility_id,order_id,label_code,type) VALUES ($1,$2,'EHR-SAMPLE','test fixture')
    RETURNING specimen_id AS id`, [facility, labOrder.id]);
  await db.query(`
    INSERT INTO lab_result (facility_id,order_id,specimen_id,analyte_id,value,unit,version,entered_by,verified_by,verified_at)
    VALUES ($1,$2,$3,$4,'one','unit',1,$5,$6,now()),
      ($1,$2,$3,$4,'two','unit',2,$5,$6,now()),
      ($1,$2,$3,$4,'unverified narrative','unit',3,$5,NULL,NULL)`,
  [facility, labOrder.id, sample.id, analyte.id, ...staffIds]);
  const { rows: [study] } = await db.query(`
    INSERT INTO imaging_study (facility_id,order_id,accession_no,modality)
    VALUES ($1,$2,'EHR-ACCESSION','Fixture modality') RETURNING study_id AS id`, [facility, imagingOrder.id]);
  await db.query(`
    INSERT INTO imaging_report (facility_id,study_id,version,findings,signed_by,signed_at)
    VALUES ($1,$2,1,'Synthetic signed report',$3,now()), ($1,$2,2,'Unsigned narrative',NULL,NULL)`,
  [facility, study.id, staffIds[1]]);
  const results = expectStatus(await visit("GET", "/results", undefined, nurse), 200);
  assert.deepEqual(results.lab.map(({ value, version }) => [value, version]), [["two", 2]]);
  assert.deepEqual(results.imaging.map(({ findings, version }) => [findings, version]), [["Synthetic signed report", 1]]);
  expectStatus(await visit("GET", "/results", undefined, foreignDoctor), 404);
  expectStatus(await visit("PATCH", `/orders/${labOrder.id}`, { action: "cancel", reason: "Test" }), 409);
});

test("clinical completion leaves the operational visit intact and supports signed late entries", async () => {
  const complete = expectStatus(await visit("POST", "/complete"), 200);
  assert.equal(complete.status, "open");
  assert.ok(complete.clinicalCompletedAt);
  const worklist = expectStatus(await ehr("GET", `visits?status=completed&query=${person.mrn}`, undefined, nurse), 200);
  assert.ok(worklist.visits.some(({ id }) => id === visitId));
  expectStatus(await visit("POST", "/vitals", { heartRate: 70 }, nurse), 409);
  expectStatus(await visit("POST", "/notes", { soap }, nurse), 409);
  expectStatus(await visit("POST", "/orders", { kind: "lab", serviceId: labItem, priority: 3 }), 409);
  const late = expectStatus(await visit("POST", `/notes/${nurseDraft.id}/sign`, { revision: nurseDraft.revision }, nurse), 200);
  assert.ok(late.signedAt);
  const cancelled = expectStatus(await visit("PATCH", `/orders/${medicationOrder.id}`, {
    action: "cancel", reason: "Synthetic cancellation reason.",
  }), 200);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.prescription.status, "stopped");
});

test("audits keep actor and record references without clinical narrative", async () => {
  const audit = expectStatus(await request("GET", `identity/audit?patientId=${person.id}`, { cookie: admin.cookie }), 200);
  assert.ok(audit.entries.some(({ action, userId }) => action.startsWith("ehr.") && userId === nurse.user.id));
  const { rows } = await db.query("SELECT details FROM audit_log WHERE patient_id=$1 AND action LIKE 'ehr.%'", [person.id]);
  const encoded = JSON.stringify(rows);
  for (const narrative of [soap.assessment, "Synthetic addendum narrative", "Synthetic dose", "Synthetic cancellation reason"]) {
    assert.ok(!encoded.includes(narrative));
  }
});
