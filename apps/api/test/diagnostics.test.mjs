import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("diagnostics");
const { request } = harness;
const password = "Diagnostics-test-only-5204!";
const secondIdentifier = "1994-06-21";
const roles = ["registrar", "doctor", "doctor_cover", "nurse", "lab", "lab_review", "radiology", "admin", "foreign_lab", "foreign_doctor"];
const actors = {};
let db, person, visitId, closedVisitId, otherFacility, analyte, extra, foreignAnalyte, labOrder, imagingOrder, secondLab;
let specimenId, replacementId, resultId, amendedId, studyId, reportId, addendumId;
const services = {};

function api(method, path, actor, body, options = {}) {
  return request(method, path, { body, cookie: actors[actor]?.cookie, ...options });
}
const chart = (path = "results", actor = "doctor", method = "GET", body) => api(method, `ehr/visits/${visitId}/${path}`, actor, body);
const resultPath = (specimen = replacementId, order = labOrder) => `lab/orders/${order}/specimens/${specimen}/results`;
const imagingPath = () => `radiology/orders/${imagingOrder}/studies/${studyId}`;
const review = (kind, id, body, actor = "doctor") => chart(`results/${kind}/${id}/review`, actor, "PATCH", body);
const custody = (id, body) => api("PATCH", `lab/orders/${labOrder}/specimens/${id}`, "lab_review", body);
const collectFields = (label, options = {}) => ({ label, type: "Training sample", mrn: person.mrn, identityCheck: secondIdentifier, ...options });
const reportFields = { findings: "Synthetic image findings.", impression: "Training report impression.", critical: true };
const labDraft = { value: "<strong>fixture value</strong>", flag: "HH" };
const schedule = { accession: "DEMO-IMG-013", modality: "Training modality", scheduledAt: "2027-02-11T10:30" };

async function sign(kind, visit = visitId, priority = 2) {
  return expectStatus(await api("POST", `ehr/visits/${visit}/orders`, "doctor", {
    kind, serviceId: services[kind], priority, requestId: randomUUID(),
  }), 201).id;
}

before(async () => {
  db = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const { rows: [other] } = await database.query(`INSERT INTO facility (code,name) VALUES ('DIAG-OTHER','Other fixture facility') RETURNING facility_id AS id`);
      otherFacility = other.id;
      const principals = roles.map((name) => ({
        name: `diag_${name}`, facility: name.startsWith("foreign_") ? "DIAG-OTHER" : "DEMO",
        role: name === "lab_review" || name === "foreign_lab" ? "lab" : name === "doctor_cover" || name === "foreign_doctor" ? "doctor" : name,
      }));
      await database.query(`INSERT INTO app_user (facility_id,role_id,username,password_hash,must_change_password)
        SELECT f.facility_id,r.role_id,p.name,$2,false FROM jsonb_to_recordset($1::jsonb)
          AS p(name text,facility text,role text) JOIN facility f ON f.code=p.facility JOIN role r ON r.code=p.role`,
      [JSON.stringify(principals), await hashPassword(password)]);
      await database.query(`INSERT INTO lab_analyte (facility_id,code,name,unit,ref_low,ref_high)
        SELECT facility_id,'DIAG-DUP','Second training observation','fixture unit',1,5 FROM facility WHERE code IN ('DEMO','DIAG-OTHER')`);
    },
  });
  await Promise.all(roles.map(async (name) => {
    const login = await request("POST", "auth/login", { body: { username: `diag_${name}`, password } });
    actors[name] = { user: expectStatus(login, 200), cookie: authCookie(login) };
  }));
  const { rows: codeRows } = await db.query(`SELECT service_id AS id,kind FROM service_catalogue WHERE code IN ('DEMO-LAB','DEMO-IMG')`);
  for (const { kind, id } of codeRows) services[kind] = id;
  const { rows: analytes } = await db.query(`SELECT a.analyte_id AS id,a.code,f.code AS facility
    FROM lab_analyte a JOIN facility f USING (facility_id)`);
  analyte = analytes.find(({ code, facility }) => code === "DEMO-OBS" && facility === "DEMO").id;
  extra = analytes.find(({ code, facility }) => code === "DIAG-DUP" && facility === "DEMO").id;
  foreignAnalyte = analytes.find(({ facility }) => facility === "DIAG-OTHER").id;
  person = expectStatus(await api("POST", "patients", "registrar", {
    firstName: "Diagnostic", lastName: "Training Patient", dob: secondIdentifier, sex: "unknown", identityStatus: "verified",
  }), 201);
  const { departments } = expectStatus(await api("GET", "scheduling/options", "registrar"), 200);
  const departmentId = departments.find(({ type }) => type === "clinical").id;
  const checkIn = () => api("POST", "scheduling/walk-ins", "registrar", { patientId: person.id, departmentId });
  const encounter = expectStatus(await checkIn(), 201);
  visitId = encounter.visitId;
  const { rows: [another] } = await db.query(`INSERT INTO visit (facility_id, patient_id, visit_no, type, status)
    VALUES ($1,$2,'DIAG-OTHER-VISIT','opd','open') RETURNING visit_id AS id`, [actors.doctor.user.facility.id, person.id]);
  closedVisitId = another.id;
  [labOrder, imagingOrder, secondLab] = [await sign("lab"), await sign("imaging"), await sign("lab", closedVisitId, 1)];
});
after(() => harness.stop());

test("only permitted accounts see matching signed work, scoped by facility and discipline", async () => {
  expectStatus(await api("GET", "lab/orders"), 401);
  for (const actor of ["doctor", "registrar", "radiology", "admin", "nurse"]) expectStatus(await api("GET", "lab/orders", actor), 403);
  expectStatus(await api("GET", "radiology/orders", "lab"), 403);
  expectStatus(await api("GET", `lab/orders/${labOrder}`, "foreign_lab"), 404);
  expectStatus(await api("GET", `lab/orders/${imagingOrder}`, "lab"), 404);
  expectStatus(await api("GET", `ehr/visits/${closedVisitId}/orders/${labOrder}/specimens`, "nurse"), 404);
  expectStatus(await chart(`orders/${labOrder}/specimens`, "doctor"), 403);
  const found = expectStatus(await api("GET", `lab/orders?query=${person.mrn}`, "lab"), 200);
  assert.deepEqual(found.orders.map(({ id }) => id), [secondLab, labOrder]);
  assert.equal(expectStatus(await api("GET", "lab/orders?page=2", "lab"), 200).orders.length, 0);
  assert.equal(expectStatus(await api("GET", "lab/orders", "foreign_lab"), 200).total, 0);
  assert.equal(expectStatus(await api("GET", "lab/analytes?query=DIAG-DUP", "lab"), 200).analytes[0].id, extra);
  assert.equal(expectStatus(await api("GET", "lab/analytes?query=DIAG-DUP", "foreign_lab"), 200).analytes[0].id, foreignAnalyte);
  expectStatus(await api("GET", "ehr/result-inbox", "nurse"), 403);
  expectStatus(await api("GET", "lab/orders?state=unknown", "lab"), 400);
});

test("specimen collection verifies two identifiers and prevents duplicate labels and cancellation", async () => {
  const path = `orders/${labOrder}/specimens`;
  expectStatus(await chart(path, "nurse", "POST", collectFields("COL-01", { identityCheck: "1994-06-20" })), 409);
  expectStatus(await chart(path, "nurse", "POST", collectFields("COL-01", { mrn: "wrong" })), 409);
  expectStatus(await api("POST", `ehr/visits/${visitId}/${path}`, "nurse", collectFields("COL-01"), { marker: false }), 403);
  specimenId = expectStatus(await chart(path, "nurse", "POST", collectFields("col-01")), 201).id;
  expectStatus(await api("POST", `lab/orders/${secondLab}/specimens`, "lab", collectFields("COL-01")), 409);
  const custodyList = expectStatus(await chart(path, "nurse"), 200);
  assert.equal(custodyList.specimens.find(({ id }) => id === specimenId).label, "COL-01");
  expectStatus(await chart(`orders/${labOrder}`, "doctor", "PATCH", { action: "cancel", reason: "Fixture cancellation" }), 409);
  expectStatus(await api("POST", resultPath(specimenId), "lab", { ...labDraft, analyteId: analyte }), 409);
});

test("receipt and rejection validate the label, and recollection preserves the rejected sample", async () => {
  expectStatus(await custody(specimenId, { action: "receive", label: "COL-02" }), 409);
  expectStatus(await custody(specimenId, { action: "reject", label: "COL-01", reason: " " }), 400);
  expectStatus(await custody(specimenId, { action: "reject", label: "col-01", reason: "Synthetic rejection reason" }), 200);
  const attempts = await Promise.all(["RECOL-01", "RECOL-02"].map((label) =>
    api("POST", `lab/orders/${labOrder}/specimens`, "lab", collectFields(label, { replacesId: specimenId }))));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409]);
  const success = attempts.find(({ status }) => status === 201);
  replacementId = success.body.id;
  let detail = expectStatus(await api("GET", `lab/orders/${labOrder}`, "lab"), 200);
  const label = detail.specimens.find(({ id }) => id === replacementId).label;
  assert.equal(detail.specimens.find(({ id }) => id === specimenId).rejectionReason, "Synthetic rejection reason");
  assert.equal(detail.specimens.find(({ id }) => id === replacementId).replacesId, specimenId);
  expectStatus(await custody(specimenId, { action: "receive", label: "COL-01" }), 409);
  expectStatus(await custody(replacementId, { action: "receive", label }), 200);
  expectStatus(await custody(replacementId, { action: "reject", label, reason: "Attempted reversal" }), 409);
  detail = expectStatus(await api("GET", `lab/orders/${labOrder}`, "lab"), 200);
  assert.ok(detail.specimens.find(({ id }) => id === replacementId).receivedAt);
  assert.equal(detail.order.status, "in_progress");
});

test("drafts stay in Lab and verification requires another account and the current revision", async () => {
  expectStatus(await api("POST", resultPath(), "lab", { ...labDraft, analyteId: foreignAnalyte }), 404);
  resultId = expectStatus(await api("POST", resultPath(), "lab", { ...labDraft, analyteId: analyte }), 201).id;
  expectStatus(await api("POST", resultPath(), "lab", { ...labDraft, analyteId: analyte }), 409);
  assert.deepEqual(expectStatus(await chart(), 200).lab, []);
  expectStatus(await review("lab", resultId, { action: "acknowledge" }), 404);
  const edit = `${resultPath()}/${resultId}`;
  expectStatus(await api("PATCH", edit, "lab_review", { ...labDraft, revision: 1 }), 403);
  expectStatus(await api("POST", `${edit}/verify`, "lab", { revision: 1 }), 403);
  expectStatus(await api("PATCH", edit, "lab", { ...labDraft, revision: 1 }), 200);
  expectStatus(await api("POST", `${edit}/verify`, "lab_review", { revision: 1 }), 409);
  expectStatus(await api("POST", `${edit}/verify`, "lab_review", { revision: 2 }), 201);
  expectStatus(await api("POST", `${edit}/verify`, "lab_review", { revision: 2 }), 201);
  const { lab } = expectStatus(await chart("results", "nurse"), 200);
  assert.deepEqual(lab.map(({ value, verifiedBy, critical }) => [value, verifiedBy, critical]), [[labDraft.value, "diag_lab_review", true]]);
  assert.ok(expectStatus(await api("GET", "lab/orders?state=complete", "lab"), 200).orders.some(({ id }) => id === labOrder));
  await assert.rejects(db.query("UPDATE lab_result SET value='changed' WHERE result_id=$1", [resultId]), { code: "23514" });
});

test("critical filters, acknowledgement and covering doctor follow-up use the current version", async () => {
  const query = `ehr/result-inbox?critical=true&query=${person.mrn}`;
  const inbox = expectStatus(await api("GET", query, "doctor"), 200);
  assert.deepEqual(inbox.results.map(({ id }) => id), [resultId]);
  assert.equal(expectStatus(await api("GET", query, "foreign_doctor"), 200).total, 0);
  expectStatus(await review("lab", resultId, { action: "acknowledge" }, "nurse"), 403);
  expectStatus(await review("lab", resultId, { action: "acknowledge" }, "foreign_doctor"), 404);
  expectStatus(await review("lab", resultId, { action: "close", outcome: "Premature closure" }), 409);
  const attempts = await Promise.all(["doctor", "doctor_cover"].map((actor) => review("lab", resultId,
    { action: "acknowledge", plan: "Synthetic follow-up plan" }, actor)));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  assert.equal(expectStatus(await api("GET", "ehr/result-inbox?status=follow_up", "doctor"), 200).results[0].id, resultId);
  expectStatus(await review("lab", resultId, { action: "close", outcome: " " }), 400);
  expectStatus(await review("lab", resultId, { action: "close", outcome: "Synthetic follow-up recorded" }, "doctor_cover"), 200);
  const { lab: [released] } = expectStatus(await chart(), 200);
  assert.equal(released.reviewStatus, "closed");
  assert.equal(released.review.closedBy, "diag_doctor_cover");
  assert.equal(released.review.plan, "Synthetic follow-up plan");
});

test("a lab amendment requires provenance, preserves the previous release until verified, and reopens review", async () => {
  expectStatus(await api("PATCH", `${resultPath()}/${resultId}`, "lab", { ...labDraft, revision: 2 }), 409);
  expectStatus(await api("POST", resultPath(), "lab", { value: "Revised", analyteId: analyte, previousId: resultId }), 409);
  amendedId = expectStatus(await api("POST", resultPath(), "lab_review", {
    value: "Revised training value", analyteId: analyte, previousId: resultId, reason: "Source correction",
  }), 201).id;
  assert.equal(expectStatus(await chart(), 200).lab[0].id, resultId);
  expectStatus(await api("POST", `${resultPath()}/${amendedId}/verify`, "lab_review", { revision: 1 }), 403);
  expectStatus(await api("POST", `${resultPath()}/${amendedId}/verify`, "lab", { revision: 1 }), 201);
  const result = expectStatus(await chart(), 200);
  assert.deepEqual(result.lab.map(({ id, version, reviewStatus }) => [id, version, reviewStatus]), [[amendedId, 2, "pending"]]);
  assert.deepEqual(result.history.lab.map(({ id, reviewStatus }) => [id, reviewStatus]), [[resultId, "closed"]]);
  expectStatus(await review("lab", resultId, { action: "acknowledge" }), 409);
  expectStatus(await review("lab", amendedId, { action: "acknowledge" }), 200);
  const another = expectStatus(await api("POST", resultPath(), "lab", { analyteId: extra, value: "Second training value" }), 201).id;
  expectStatus(await api("POST", `${resultPath()}/${another}/verify`, "lab_review", { revision: 1 }), 201);
  const { lab } = expectStatus(await chart(), 200);
  assert.deepEqual(lab.find(({ id }) => id === another).refHigh, "5");
});

test("Radiology schedules in facility time, guards stale reschedules, and checks accession and identity", async () => {
  const route = `radiology/orders/${imagingOrder}/studies`;
  expectStatus(await api("POST", route, "radiology", { ...schedule, scheduledAt: "2027-02-30T10:30" }), 400);
  studyId = expectStatus(await api("POST", route, "radiology", schedule), 201).id;
  expectStatus(await api("POST", route, "radiology", schedule), 409);
  const detail = expectStatus(await api("GET", `radiology/orders/${imagingOrder}`, "radiology"), 200);
  assert.equal(detail.studies[0].scheduledAt, "2027-02-11T07:30:00.000Z");
  expectStatus(await api("POST", `${imagingPath()}/reports`, "radiology", reportFields), 409);
  const change = { scheduledAt: "2027-02-11T11:00", expectedScheduledAt: detail.studies[0].scheduledAt };
  expectStatus(await api("PATCH", imagingPath(), "radiology", change), 200);
  expectStatus(await api("PATCH", imagingPath(), "radiology", change), 409);
  const performance = { accession: schedule.accession, mrn: person.mrn, identityCheck: secondIdentifier, studyReference: "TRAINING-STUDY-13" };
  expectStatus(await api("POST", `${imagingPath()}/perform`, "radiology", { ...performance, accession: "WRONG" }), 409);
  expectStatus(await api("POST", `${imagingPath()}/perform`, "radiology", { ...performance, identityCheck: "2026-01-01" }), 409);
  expectStatus(await api("POST", `${imagingPath()}/perform`, "radiology", performance), 201);
  expectStatus(await api("POST", `${imagingPath()}/perform`, "radiology", performance), 409);
});

test("signing and adding an imaging addendum preserve reports and create independent review", async () => {
  const reports = `${imagingPath()}/reports`;
  reportId = expectStatus(await api("POST", reports, "radiology", reportFields), 201).id;
  assert.deepEqual(expectStatus(await chart(), 200).imaging, []);
  expectStatus(await api("PATCH", `${reports}/${reportId}`, "radiology", { ...reportFields, revision: 1 }), 200);
  expectStatus(await api("POST", `${reports}/${reportId}/sign`, "radiology", { revision: 1 }), 409);
  expectStatus(await api("POST", `${reports}/${reportId}/sign`, "radiology", { revision: 2 }), 201);
  expectStatus(await api("POST", `${reports}/${reportId}/sign`, "radiology", { revision: 2 }), 201);
  const first = expectStatus(await chart(), 200).imaging[0];
  assert.equal(first.studyReference, "TRAINING-STUDY-13");
  assert.equal(first.critical, true);
  expectStatus(await review("imaging", reportId, { action: "acknowledge", plan: "Fixture imaging follow-up" }), 200);
  expectStatus(await api("POST", reports, "radiology", { ...reportFields, previousId: reportId }), 409);
  addendumId = expectStatus(await api("POST", reports, "radiology", {
    ...reportFields, previousId: reportId, critical: false, reason: "Training correction", impression: "Revised fixture impression",
  }), 201).id;
  assert.equal(expectStatus(await chart(), 200).imaging[0].reviewStatus, "follow_up");
  expectStatus(await api("POST", `${reports}/${addendumId}/sign`, "radiology", { revision: 1 }), 201);
  const amended = expectStatus(await chart(), 200);
  assert.equal(amended.imaging[0].reviewStatus, "pending");
  assert.equal(amended.imaging[0].id, addendumId);
  assert.equal(amended.history.imaging[0].review.plan, "Fixture imaging follow-up");
  const outstanding = expectStatus(await api("GET", "ehr/result-inbox?status=follow_up", "doctor"), 200);
  assert.equal(outstanding.results.find(({ id }) => id === reportId).latest, false);
  expectStatus(await review("imaging", reportId, { action: "acknowledge" }), 409);
  expectStatus(await review("imaging", reportId, { action: "close", outcome: "Reconciled with the new release" }), 200);
  expectStatus(await review("imaging", addendumId, { action: "acknowledge" }), 200);
  await assert.rejects(db.query("DELETE FROM imaging_report WHERE report_id=$1", [reportId]), { code: "23514" });
});

test("signed diagnostics can finish after clinical completion and cancelled orders stay out of worklists", async () => {
  expectStatus(await api("PATCH", `ehr/visits/${closedVisitId}/orders/${secondLab}`, "doctor", { action: "cancel", reason: "Fixture cancellation" }), 200);
  expectStatus(await api("GET", `lab/orders/${secondLab}`, "lab"), 404);
  expectStatus(await api("POST", `lab/orders/${secondLab}/specimens`, "lab", collectFields("CANCELLED")), 409);
  const another = await sign("lab", closedVisitId);
  await db.query("UPDATE visit SET status='closed',closed_at=clock_timestamp() WHERE visit_id=$1", [closedVisitId]);
  expectStatus(await api("POST", `lab/orders/${another}/specimens`, "lab", collectFields("AFTER-CLOSE")), 201);
});

test("audit events identify actors without storing result text, rejection reasons or plans", async () => {
  const { rows } = await db.query("SELECT action,entity_id,details,patient_id FROM audit_log WHERE action LIKE 'diagnostics.%'");
  for (const action of ["specimen_collected", "specimen_rejected", "specimen_recollected", "specimen_received",
    "lab_result_verified", "lab_amendment_drafted", "study_scheduled", "study_rescheduled", "study_performed",
    "imaging_report_signed", "imaging_addendum_drafted", "result_acknowledged", "follow_up_closed"]) {
    assert.ok(rows.some((row) => row.action === `diagnostics.${action}` && row.patient_id === person.id), action);
  }
  assert.ok(rows.every(({ details }) => Object.keys(details).length === 0));
  assert.equal(rows.filter(({ action, entity_id }) => action === "diagnostics.lab_result_verified" && entity_id === resultId).length, 1);
});
