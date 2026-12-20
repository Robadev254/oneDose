import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("inpatient");
const password = "Inpatient-test-only-5821!";
const dob = "1994-07-22";
const accounts = [
  ["doctor","doctor","DEMO"],["registrar","registrar","DEMO"],["nurse","nurse","DEMO"],["receiver","nurse","DEMO"],
  ["cover","nurse","DEMO"],["lab","lab","DEMO"],["foreign","nurse","IP-OTHER"],
];
const actors = {};
let db, ward, step, patients, requestId, secondRequestId, admissionId, transferId, taskId, doctorTask, handoffId, planId;
let foreignBed;
const adt = (verb, path, role, body, overrides) => http(verb, `adt/${path}`, role, body, overrides);
const stay = (verb, suffix, role, body) => adt(verb, `admissions/${admissionId}${suffix}`, role, body);
const request = (verb, suffix, role, body) => adt(verb, `requests/${requestId}${suffix}`, role, body);
const change = (path, role, body) => http("PATCH", `tasks/${path}`, role, body);
const board = (role = "nurse") => adt("GET","board",role).then((r) => expectStatus(r,200).wards);
const confirm = () => ({ mrn: patients[0].mrn, identityCheck: dob });
const cmd = (body) => ({ ...body, commandId: randomUUID() });
function http(method, path, actor, body, overrides = {}) {
  return harness.request(method, path, { cookie: actors[actor]?.cookie, body, ...overrides });
}
async function place(wardId, code) {
  const classes = await board();
  const bed = classes.find(({ id }) => id === wardId).beds.find((bed) => bed.code === code);
  return { bedId: bed.id, revision: bed.revision, status: bed.status };
}
async function queue(role = "nurse") {
  return expectStatus(await adt("GET","handoffs",role),200).items;
}
before(async () => {
  db = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (db) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const credentials = await hashPassword(password);
      await db.query("INSERT INTO facility (code,name) VALUES ('IP-OTHER','Foreign test facility')");
      await db.query(`INSERT INTO app_user (facility_id,role_id,username,password_hash,must_change_password)
        SELECT f.facility_id,r.role_id,'ip_test_' || a.name,$2,false
        FROM jsonb_to_recordset($1::jsonb) AS a(name text,role text,facility text)
        JOIN facility f ON f.code=a.facility JOIN role r ON r.code=a.role`,
      [JSON.stringify(accounts.map(([name,role,facility]) => ({ name,role,facility }))), credentials]);
      const { rows: [foreign] } = await db.query(`
        WITH d AS (INSERT INTO department (facility_id,name,type) SELECT facility_id,'Other ward department','ward'
          FROM facility WHERE code='IP-OTHER' RETURNING facility_id,department_id),
        w AS (INSERT INTO ward (facility_id,department_id,name) SELECT facility_id,department_id,'Other ward' FROM d
          RETURNING facility_id,ward_id)
        INSERT INTO bed (facility_id,ward_id,code) SELECT facility_id,ward_id,'OTHER-01' FROM w RETURNING bed_id AS id
      `);
      foreignBed = foreign.id;
    },
  });
  for (const [role] of accounts) {
    const response = await http("POST", "auth/login", undefined, { username: `ip_test_${role}`, password });
    actors[role] = { user: expectStatus(response,200), cookie: authCookie(response) };
  }
  const wards = await board();
  ward = wards.find(({ name }) => name === "Demo Ward");
  step = wards.find(({ name }) => name === "Demo Step-down Ward");
  const { departments } = expectStatus(await http("GET","scheduling/options","registrar"),200);
  const departmentId = departments.find(({ type }) => type === "clinical").id;
  patients = [];
  for (const firstName of ["Primary", "Second"]) {
    const patient = expectStatus(await http("POST","patients","registrar", {
      firstName, lastName: "Synthetic Patient", dob, sex: "unknown", identityStatus: "verified",
    }),201);
    const checkIn = expectStatus(await http("POST","scheduling/walk-ins","registrar", { patientId: patient.id, departmentId }),201);
    patients.push({ ...patient, visitId: checkIn.visitId, ticketId: checkIn.id });
  }
});
after(() => harness.stop());

test("doctor signs an admission against a checked-in visit; roles and facilities stay scoped", async () => {
  const path = `visits/${patients[0].visitId}/requests`;
  const input = cmd({ wardId: ward.id, reason: "Synthetic reason for inpatient observation" });
  expectStatus(await adt("GET","board",undefined),401);
  expectStatus(await adt("GET","board","lab"),403);
  expectStatus(await http("GET","tasks","lab"),403);
  assert.equal((await board("foreign")).length,1);
  expectStatus(await adt("POST",path,"nurse",input),403);
  expectStatus(await adt("POST",path,"doctor",input,{ marker: false }),403);
  const concurrent = await Promise.all([adt("POST",path,"doctor",input),adt("POST",path,"doctor",input)]);
  [requestId] = concurrent.map((r) => expectStatus(r,201).id);
  assert.equal(concurrent[1].body.id, requestId);
  expectStatus(await adt("POST",path,"doctor",{ ...input, reason: "Changed request" }),409);
  expectStatus(await adt("POST",path,"doctor",cmd({ wardId: ward.id, reason: "Duplicate request" })),409);
  expectStatus(await request("GET","","foreign"),404);
  const adminView = expectStatus(await request("GET","","registrar"),200);
  assert.equal(adminView.reason,null);
  assert.equal(expectStatus(await request("GET","","doctor"),200).reason,input.reason);
  const chart = expectStatus(await http("GET",`ehr/visits/${patients[0].visitId}`,"doctor"),200);
  assert.equal(chart.visit.admissionRequestId,requestId);
  secondRequestId = expectStatus(await adt("POST",`visits/${patients[1].visitId}/requests`,"doctor",
    cmd({ wardId: ward.id, reason: "Second fixture request" })),201).id;
  assert.equal(expectStatus(await adt("GET","requests?status=active","registrar"),200).total,2);
});

test("compatible reservations serialize and remain reversible before arrival", async () => {
  const { bedId, revision } = await place(ward.id,"D01");
  const wrong = await place(step.id,"S01");
  expectStatus(await request("POST","/reserve","registrar",cmd({ bedId: wrong.bedId, revision: wrong.revision })),409);
  expectStatus(await request("POST","/reserve","registrar",cmd({ bedId: foreignBed, revision: 1 })),404);
  const attempts = await Promise.all([requestId,secondRequestId].map((key) =>
    adt("POST",`requests/${key}/reserve`,"registrar",cmd({ bedId,revision }))));
  assert.deepEqual(attempts.map(({ status }) => status).sort(),[201,409]);
  const winner = attempts[0].status === 201 ? requestId : secondRequestId;
  assert.equal((await place(ward.id,"D01")).status,"reserved");
  expectStatus(await adt("POST",`requests/${winner}/state`,"registrar",cmd({ action: "release",bedId })),201);
  const free = await place(ward.id,"D01");
  assert.equal(free.status,"free");
  expectStatus(await request("POST","/reserve","registrar",cmd({ bedId,revision })),409);
  expectStatus(await request("POST","/reserve","registrar",cmd({ bedId,revision: free.revision })),201);
  expectStatus(await adt("POST",`requests/${secondRequestId}/state`,"doctor",cmd({
    action: "cancel",bedId: null,reason: "Synthetic change",
  })),201);
  assert.equal(expectStatus(await adt("GET","requests?status=ended","registrar"),200).total,1);
});

test("receiving nurse verifies patient identity and keeps the original visit", async () => {
  const { bedId } = await place(ward.id,"D01");
  expectStatus(await request("POST","/admit","registrar",cmd({ bedId,...confirm() })),403);
  expectStatus(await request("POST","/admit","nurse",cmd({ bedId,...confirm(),identityCheck: "1994-07-23" })),409);
  const input = cmd({ bedId,...confirm() });
  admissionId = expectStatus(await request("POST","/admit","nurse",input),201).id;
  assert.equal(expectStatus(await request("POST","/admit","nurse",input),201).id,admissionId);
  assert.equal((await place(ward.id,"D01")).status,"occupied");
  const wardStay = expectStatus(await stay("GET","","nurse"),200);
  assert.equal(wardStay.admission.ownerId,actors.nurse.user.id);
  assert.equal(wardStay.admission.visitId,patients[0].visitId);
  const clinical = expectStatus(await http("GET",`ehr/visits/${patients[0].visitId}`,"doctor"),200);
  assert.equal(clinical.visit.departmentName,ward.name);
  assert.equal(clinical.visit.admissionId,admissionId);
  assert.equal(clinical.visit.admissionRequestId,null);
  const { rows: [visit] } = await db.query("SELECT type,status FROM visit WHERE visit_id=$1",[patients[0].visitId]);
  assert.deepEqual(visit,{ type:"ipd", status:"open" });
  const { rows: [ticket] } = await db.query("SELECT status FROM queue_ticket WHERE ticket_id=$1",[patients[0].ticketId]);
  assert.equal(ticket.status,"cancelled");
  expectStatus(await stay("GET","","foreign"),404);
  expectStatus(await adt("POST",`visits/${patients[0].visitId}/requests`,"doctor",cmd({ wardId: ward.id,reason:"Duplicate admission" })),409);
});

test("tasks can be assigned and started; due times use the facility time zone", async () => {
  const path = `tasks/admissions/${admissionId}`;
  expectStatus(await http("POST",path,"nurse",cmd({ title:"Wrong employee",assigneeId:actors.foreign.user.id,priority:"routine" })),404);
  const input = cmd({ title:"Ward follow-up", assigneeId:actors.nurse.user.id, priority:"priority",due:"2027-02-04T09:00" });
  taskId = expectStatus(await http("POST",path,"doctor",input),201).id;
  assert.equal(expectStatus(await http("POST",path,"doctor",input),201).id,taskId);
  doctorTask = expectStatus(await http("POST",path,"doctor",cmd({
    title:"Review outstanding results",assigneeId:actors.doctor.user.id,priority:"routine",
  })),201).id;
  expectStatus(await change(taskId,"receiver",cmd({ action:"start",revision:1 })),403);
  expectStatus(await change(taskId,"nurse",cmd({ action:"start",revision:1 })),200);
  const list = expectStatus(await http("GET","tasks","nurse"),200);
  assert.deepEqual(list.items.map(({ id }) => id),[taskId]);
  assert.equal(new Date(list.items[0].dueAt).toISOString(),"2027-02-04T06:00:00.000Z");
  assert.equal(list.items[0].status,"in_progress");
  assert.equal(expectStatus(await http("GET",`tasks?admissionId=${admissionId}`,"doctor"),200).total,2);
  expectStatus(await http("GET",`tasks/${taskId}`,"foreign"),404);
});

test("transfer keeps the original bed and nurse until the named receiver accepts", async () => {
  const dest = await place(step.id,"S01");
  const input = cmd({ bedId: dest.bedId,revision: dest.revision,receiverId: actors.receiver.user.id,reason:"Fixture transfer" });
  expectStatus(await stay("POST","/transfers","cover",input),403);
  transferId = expectStatus(await stay("POST","/transfers","nurse",input),201).id;
  assert.equal((await place(ward.id,"D01")).status,"occupied");
  assert.equal((await place(step.id,"S01")).status,"reserved");
  const chart = expectStatus(await stay("GET","","nurse"),200);
  assert.equal(chart.transfer.id,transferId);
  assert.equal(chart.admission.ownerId,actors.nurse.user.id);
  assert.deepEqual((await queue("receiver")).map(({ direction }) => direction),["Incoming"]);
  assert.deepEqual((await queue("nurse")).map(({ direction }) => direction),["Outgoing"]);
  assert.deepEqual(await queue("cover"),[]);
  expectStatus(await stay("POST","/handoffs","nurse",cmd({
    receiverId: actors.cover.user.id,situation:"Training situation",nextActions:"Fixture action",
  })),409);
  const decision = `/custody/transfer/${transferId}`;
  expectStatus(await stay("POST",decision,"nurse",cmd({ action:"accept",...confirm() })),403);
  expectStatus(await stay("POST",decision,"receiver",cmd({ action:"accept",...confirm(),mrn:"Wrong" })),409);
  const accept = cmd({ action:"accept",...confirm() });
  expectStatus(await stay("POST",decision,"receiver",accept),201);
  expectStatus(await stay("POST",decision,"receiver",accept),201);
  assert.equal((await place(ward.id,"D01")).status,"cleaning");
  assert.equal((await place(step.id,"S01")).status,"occupied");
  assert.equal(expectStatus(await stay("GET","","receiver"),200).admission.ownerId,actors.receiver.user.id);
  const { rows } = await db.query("SELECT transfer_id FROM bed_transfer WHERE inpatient_transfer_id=$1",[transferId]);
  assert.equal(rows.length,1);
  const moved = expectStatus(await http("GET",`tasks/${taskId}`,"receiver"),200);
  assert.equal(moved.task.assigneeId,actors.receiver.user.id);
  assert.equal(moved.task.status,"in_progress");
  assert.equal(moved.events[0].action,"reassigned");
});

test("returned and declined offers release capacity, and cleaning has its own confirmation", async () => {
  const cleaning = await place(ward.id,"D01");
  expectStatus(await adt("POST",`beds/${cleaning.bedId}/clean`,"registrar",cmd({revision:cleaning.revision})),403);
  expectStatus(await adt("POST",`beds/${cleaning.bedId}/clean`,"nurse",cmd({revision:cleaning.revision - 1})),409);
  expectStatus(await adt("POST",`beds/${cleaning.bedId}/clean`,"nurse",cmd({revision:cleaning.revision})),201);
  assert.equal((await place(ward.id,"D01")).status,"free");
  for (const action of ["decline","cancel"]) {
    const dest = await place(ward.id,"D01");
    const offer = expectStatus(await stay("POST","/transfers","receiver",cmd({
      bedId:dest.bedId,revision:dest.revision,receiverId:actors.cover.user.id,reason:"Alternate fixture move",
    })),201).id;
    expectStatus(await stay("POST",`/custody/transfer/${offer}`,action === "cancel" ? "receiver" : "cover",
      cmd({action,reason:"Fixture decision"})),201);
    assert.equal((await place(ward.id,"D01")).status,"free");
    assert.equal((await place(step.id,"S01")).status,"occupied");
  }
});

test("shift handoff reassigns only the sender's active tasks on acceptance", async () => {
  const input = { receiverId: actors.cover.user.id,situation:"Synthetic shift context",nextActions:"Follow the synthetic tasks." };
  let proposed = expectStatus(await stay("POST","/handoffs","receiver",cmd(input)),201).id;
  expectStatus(await stay("POST",`/custody/handoff/${proposed}`,"cover",cmd({action:"decline",reason:"Fixture refusal"})),201);
  assert.equal(expectStatus(await stay("GET","","receiver"),200).admission.ownerId,actors.receiver.user.id);
  handoffId = expectStatus(await stay("POST","/handoffs","receiver",cmd(input)),201).id;
  let detail = expectStatus(await stay("GET","","cover"),200);
  assert.equal(detail.handoff.id,handoffId);
  assert.equal(detail.admission.ownerId,actors.receiver.user.id);
  assert.equal(expectStatus(await http("GET",`tasks/${taskId}`,"cover"),200).task.assigneeId,actors.receiver.user.id);
  expectStatus(await stay("POST",`/custody/handoff/${handoffId}`,"nurse",cmd({action:"accept",...confirm()})),403);
  expectStatus(await stay("POST",`/custody/handoff/${handoffId}`,"cover",cmd({action:"accept",...confirm()})),201);
  detail = expectStatus(await stay("GET","","cover"),200);
  assert.equal(detail.admission.ownerId,actors.cover.user.id);
  assert.equal(detail.handoff,null);
  assert.ok(detail.history.some(({ id, status }) => id === handoffId && status === "accepted"));
  const moved = expectStatus(await http("GET",`tasks/${taskId}`,"cover"),200);
  assert.equal(moved.task.assigneeId,actors.cover.user.id);
  assert.equal(expectStatus(await http("GET",`tasks/${doctorTask}`,"doctor"),200).task.assigneeId,actors.doctor.user.id);
  expectStatus(await change(taskId,"receiver",cmd({ action:"complete",revision:moved.task.revision })),403);
  expectStatus(await change(taskId,"cover",cmd({ action:"complete",revision:moved.task.revision,note:"Care task completed." })),200);
});

test("task ownership can be reassigned or cancelled independently and tracks stale revisions", async () => {
  const item = expectStatus(await http("POST",`tasks/admissions/${admissionId}`,"doctor",cmd({
    title:"Training task to reassign",assigneeId:actors.cover.user.id,priority:"urgent",
  })),201).id;
  expectStatus(await change(item,"nurse",cmd({action:"assign",revision:1,assigneeId:actors.nurse.user.id})),403);
  expectStatus(await change(item,"doctor",cmd({action:"assign",revision:1,assigneeId:actors.nurse.user.id,note:"Fixture coverage"})),200);
  expectStatus(await change(item,"nurse",cmd({action:"cancel",revision:1,note:"Stale"})),409);
  expectStatus(await change(item,"nurse",cmd({action:"cancel",revision:2,note:"Fixture task no longer needed"})),200);
  const detail = expectStatus(await http("GET",`tasks/${item}`,"doctor"),200);
  assert.equal(detail.task.status,"cancelled");
  assert.deepEqual(detail.events.map(({ action }) => action),["cancelled","reassigned","created"]);
});

test("doctor signs and can replace a withdrawn plan; departure needs the current plan and responsible nurse", async () => {
  const plan = cmd({ summary:"Synthetic discharge summary",followUp:"Synthetic follow-up plan" });
  expectStatus(await stay("POST","/discharges","cover",plan),403);
  const old = expectStatus(await stay("POST","/discharges","doctor",plan),201).id;
  expectStatus(await stay("POST",`/discharges/${old}/withdraw`,"doctor",cmd({reason:"Fixture plan revised"})),201);
  planId = expectStatus(await stay("POST","/discharges","doctor",cmd({ summary:"Revised synthetic summary",followUp:"Revised plan" })),201).id;
  const params = cmd({ ...confirm(),note:"Verified preparation and departure." });
  expectStatus(await stay("POST",`/discharges/${old}/depart`,"cover",params),409);
  expectStatus(await stay("POST",`/discharges/${planId}/depart`,"nurse",params),403);
  const pending = expectStatus(await stay("POST","/handoffs","cover",cmd({
    receiverId:actors.nurse.user.id,situation:"Training",nextActions:"Training actions",
  })),201).id;
  expectStatus(await stay("POST",`/discharges/${planId}/depart`,"cover",params),409);
  expectStatus(await stay("POST",`/custody/handoff/${pending}`,"cover",cmd({action:"cancel",reason:"Departing patient"})),201);
  expectStatus(await stay("POST",`/discharges/${planId}/depart`,"cover",params),201);
  expectStatus(await stay("POST",`/discharges/${planId}/depart`,"cover",params),201);
  const detail = expectStatus(await stay("GET","","doctor"),200);
  assert.ok(detail.admission.dischargedAt);
  assert.equal(detail.discharge.status,"departed");
  assert.equal(detail.discharge.summary,"Revised synthetic summary");
  assert.equal((await place(step.id,"S01")).status,"cleaning");
  assert.ok(!Object.hasOwn(expectStatus(await stay("GET","","registrar"),200),"discharge"));
  const { rows: [visit] } = await db.query("SELECT status,clinical_completed_by FROM visit WHERE visit_id=$1",[patients[0].visitId]);
  assert.deepEqual(visit,{status:"closed",clinical_completed_by:actors.doctor.user.id});
  assert.equal(expectStatus(await adt("GET","admissions?status=ended","registrar"),200).total,1);
  const remaining = expectStatus(await http("GET",`tasks/${doctorTask}`,"doctor"),200).task;
  expectStatus(await change(doctorTask,"doctor",cmd({action:"complete",revision:remaining.revision})),200);
});

test("an available nurse can recover custody and tasks when the old account requires a reset", async () => {
  const visit = patients[1];
  const staged = expectStatus(await adt("POST",`visits/${visit.visitId}/requests`,"doctor",cmd({
    wardId:ward.id,reason:"Recovery fixture",
  })),201).id;
  const { bedId, revision } = await place(ward.id,"D02");
  expectStatus(await adt("POST",`requests/${staged}/reserve`,"registrar",cmd({bedId,revision})),201);
  const identity = {mrn:visit.mrn, identityCheck:dob};
  const stayId = expectStatus(await adt("POST",`requests/${staged}/admit`,"receiver",cmd({bedId,...identity})),201).id;
  const item = expectStatus(await http("POST",`tasks/admissions/${stayId}`,"doctor",cmd({
    title:"Transfer on recovery",assigneeId:actors.receiver.user.id,priority:"priority",
  })),201).id;
  const claim = cmd({...identity,reason:"Fixture coverage recovery"});
  expectStatus(await adt("POST",`admissions/${stayId}/claim`,"nurse",claim),409);
  for (let attempt = 0; attempt < 3; attempt++) {
    expectStatus(await http("POST", "auth/login", undefined, {
      username: actors.receiver.user.username, password: "Wrong-inpatient-fixture!",
    }), 401);
  }
  const unavailable = expectStatus(await adt("GET", `admissions/${stayId}`, "nurse"), 200);
  assert.equal(unavailable.admission.ownerActive, false);
  expectStatus(await http("POST", `tasks/admissions/${stayId}`, "doctor", cmd({
    title: "Unavailable task owner", assigneeId: actors.receiver.user.id, priority: "priority",
  })), 404);
  expectStatus(await adt("POST",`admissions/${stayId}/claim`,"nurse",claim),201);
  const newOwner = expectStatus(await adt("GET",`admissions/${stayId}`,"nurse"),200);
  assert.equal(newOwner.admission.ownerId,actors.nurse.user.id);
  assert.equal(newOwner.history[0].kind,"Custody claim");
  assert.equal(expectStatus(await http("GET",`tasks/${item}`,"nurse"),200).task.assigneeId,actors.nurse.user.id);
});

test("temporary identities use the exact chart name with MRN when date of birth is missing", async () => {
  const { rows: [temporary] } = await db.query(`
    WITH patient AS (
      INSERT INTO patient (facility_id,mrn,first_name,last_name,identity_status,sex)
      VALUES ($1,'IP-TEMP-FIXTURE','Temporary','Fixture','temporary','unknown') RETURNING facility_id,patient_id,mrn
    )
    INSERT INTO visit (facility_id,patient_id,visit_no,type)
    SELECT facility_id,patient_id,'IP-TEMP-VIS','opd' FROM patient RETURNING visit_id AS id
  `, [actors.nurse.user.facility.id]);
  const key = expectStatus(await adt("POST",`visits/${temporary.id}/requests`,"doctor",cmd({
    wardId:ward.id,reason:"Temporary identity fixture",
  })),201).id;
  const { bedId,revision } = await place(ward.id,"D01");
  expectStatus(await adt("POST",`requests/${key}/reserve`,"nurse",cmd({bedId,revision})),201);
  const fields = {bedId,mrn:"IP-TEMP-FIXTURE"};
  expectStatus(await adt("POST",`requests/${key}/admit`,"nurse",cmd({...fields,identityCheck:"Another person"})),409);
  expectStatus(await adt("POST",`requests/${key}/admit`,"nurse",cmd({...fields,identityCheck:"temporary   fixture"})),201);
});

test("write audit contains no clinical text and command replays keep a single event", async () => {
  const { rows } = await db.query("SELECT action,entity_id,details FROM audit_log WHERE action LIKE 'inpatient.%'");
  assert.equal(rows.filter(({ action,entity_id }) => action === "inpatient.discharge_departed" && entity_id === admissionId).length,1);
  assert.equal(rows.filter(({ action,entity_id }) => action === "inpatient.transfer_accepted" && entity_id === transferId).length,1);
  assert.ok(!JSON.stringify(rows).includes("Synthetic"));
});
