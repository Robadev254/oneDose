import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("scheduling");
const { request } = harness;
const password = "Scheduling-test-only-5048!";
const zone = "Africa/Nairobi";
const dateFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
});
const day = (delta = 0) => dateFormat.format(new Date(Date.now() + delta * 86400000));

let db;
let admin;
let registrar;
let nurse;
let doctor;
let pharmacist;
let temporary;
let foreign;
let department;
let destination;
let foreignDepartment;
let foreignPatient;
let clinician;
let mainPatient;
let booked;

async function signIn(username) {
  const response = await request("POST", "auth/login", { body: { username, password } });
  return { user: expectStatus(response, 200), cookie: authCookie(response) };
}

function schedule(method, path, body, actor = registrar, options = {}) {
  return request(method, `scheduling/${path}`, { cookie: actor.cookie, body, ...options });
}

function slot(date = day(), start = "10:00", end = "10:30", overrides = {}) {
  return {
    departmentId: department.id, staffId: clinician.id,
    startAt: `${date}T${start}`, endAt: `${date}T${end}`, ...overrides,
  };
}

async function patient(name, actor = registrar) {
  return expectStatus(await request("POST", "patients", {
    cookie: actor.cookie,
    body: { firstName: name, lastName: "Scheduling Fixture", dob: "1995-07-11", sex: "unknown", identityStatus: "verified" },
  }), 201);
}

async function book(record, fields, actor) {
  return expectStatus(await schedule("POST", "appointments", { patientId: record.id, ...fields }, actor), 201);
}

function changeAppointment(record, action, fields = {}, actor) {
  return schedule("PATCH", `appointments/${record.id}`, { action, version: record.version, ...fields }, actor);
}

function changeTicket(record, action, fields = {}, actor) {
  return schedule("PATCH", `queue/${record.id}`, { action, version: record.version, ...fields }, actor);
}

before(async () => {
  db = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const passwordHash = await hashPassword(password);
      await database.query("INSERT INTO facility (code, name) VALUES ('SCHEDULING-OTHER', 'Scheduling Test Clinic')");
      await database.query(`
        INSERT INTO app_user (facility_id, role_id, username, password_hash, must_change_password)
        SELECT f.facility_id, r.role_id, account.username, $1, account.must_change_password
        FROM (VALUES
          ('DEMO', 'admin', 'schedule_admin', false),
          ('DEMO', 'registrar', 'schedule_registrar', false),
          ('DEMO', 'nurse', 'schedule_nurse', false),
          ('DEMO', 'doctor', 'schedule_doctor', false),
          ('DEMO', 'pharmacist', 'schedule_pharmacist', false),
          ('DEMO', 'registrar', 'schedule_temporary', true),
          ('SCHEDULING-OTHER', 'registrar', 'schedule_foreign', false)
        ) AS account(facility, role, username, must_change_password)
        JOIN facility f ON f.code = account.facility
        JOIN role r ON r.code = account.role
      `, [passwordHash]);
      const { rows: [row] } = await database.query(`
        INSERT INTO department (facility_id, name, type)
        SELECT facility_id, 'Foreign outpatient', 'clinical' FROM facility WHERE code = 'SCHEDULING-OTHER'
        RETURNING department_id AS id
      `);
      foreignDepartment = row;
    },
  });
  [admin, registrar, nurse, doctor, pharmacist, temporary, foreign] = await Promise.all(
    ["admin", "registrar", "nurse", "doctor", "pharmacist", "temporary", "foreign"]
      .map((role) => signIn(`schedule_${role}`)),
  );
  const options = expectStatus(await schedule("GET", "options"), 200);
  department = options.departments.find(({ name }) => name === "Outpatient");
  destination = options.departments.find(({ id }) => id !== department.id);
  clinician = options.clinicians.find(({ id }) => id === doctor.user.id);
  assert.ok(department && destination && clinician);
  mainPatient = await patient("Orchid", admin);
  foreignPatient = await patient("Foreign", foreign);
});

after(harness.stop);

test("scheduling authorizes the intended roles and scopes patient access to the facility", async () => {
  expectStatus(await request("GET", "scheduling/options"), 401);
  expectStatus(await schedule("GET", "options", undefined, pharmacist), 403);
  expectStatus(await schedule("GET", "options", undefined, temporary), 403);
  expectStatus(await schedule("GET", "options", undefined, nurse), 200);
  expectStatus(await schedule("GET", "options", undefined, doctor), 200);
  expectStatus(await schedule("GET", "options", undefined, admin), 200);
  expectStatus(await request("GET", `patients/${mainPatient.id}`, { cookie: admin.cookie }), 200);
  expectStatus(await request("GET", `patients/${foreignPatient.id}`, { cookie: admin.cookie }), 404);
  expectStatus(await schedule("POST", "appointments", { patientId: mainPatient.id, ...slot() }, nurse), 403);
  expectStatus(await schedule("POST", "walk-ins", { patientId: mainPatient.id, departmentId: department.id }, registrar, { marker: false }), 403);
  const options = expectStatus(await schedule("GET", "options", undefined, foreign), 200);
  assert.deepEqual(options.departments.map(({ id }) => id), [foreignDepartment.id]);
  assert.deepEqual(options.clinicians, []);
});

test("a clinician who must reset their password is unavailable for new bookings", async () => {
  await db.query("UPDATE app_user SET password_reset_required=true WHERE user_id=$1", [doctor.user.id]);
  try {
    const options = expectStatus(await schedule("GET", "options"), 200);
    assert(!options.clinicians.some(({ id }) => id === doctor.user.id));
    expectStatus(await schedule("POST", "appointments", { patientId: mainPatient.id, ...slot() }, registrar), 404);
  } finally {
    await db.query("UPDATE app_user SET password_reset_required=false WHERE user_id=$1", [doctor.user.id]);
  }
});

test("books a patient in local facility time and lists by day and department", async () => {
  booked = await book(mainPatient, slot(), admin);
  assert.equal(booked.patientId, mainPatient.id);
  assert.equal(booked.staffId, doctor.user.id);
  assert.equal(booked.startAt, `${day()}T07:00:00.000Z`);
  assert.equal(booked.status, "booked");
  assert.equal(booked.version, 1);
  const list = await schedule("GET", `appointments?date=${day()}&departmentId=${department.id}`);
  const body = expectStatus(list, 200);
  assert.equal(list.cacheControl, "no-store");
  assert.deepEqual(body.appointments, [booked]);
  assert.equal(body.total, 1);
  assert.equal(expectStatus(await schedule("GET", `appointments?date=${day(1)}`), 200).total, 0);
});

test("booking rejects conflicting, inactive, invalid and cross-facility records", async () => {
  const second = await patient("Thistle");
  expectStatus(await schedule("POST", "appointments", { patientId: second.id, ...slot(day(), "10:15", "10:45") }), 409);
  expectStatus(await schedule("POST", "appointments", { patientId: mainPatient.id, ...slot(day(), "10:15", "10:45", { staffId: null }) }), 409);
  expectStatus(await schedule("POST", "appointments", { patientId: second.id, ...slot(day(), "12:30", "12:00") }), 400);
  expectStatus(await schedule("GET", "appointments?date=2027-02-30"), 400);
  expectStatus(await schedule("POST", "appointments", { patientId: foreignPatient.id, ...slot(day(1)) }), 404);
  expectStatus(await schedule("POST", "appointments", {
    patientId: mainPatient.id, ...slot(day(1), "10:00", "10:30", { departmentId: foreignDepartment.id }),
  }), 404);
  expectStatus(await schedule("POST", "appointments", {
    patientId: mainPatient.id, ...slot(day(1), "10:00", "10:30", { staffId: pharmacist.user.id }),
  }), 404);
  await db.query("UPDATE patient SET status = 'deceased' WHERE patient_id = $1", [second.id]);
  expectStatus(await schedule("POST", "walk-ins", { patientId: second.id, departmentId: department.id }), 404);
});

test("rescheduling, cancellation and no-show have versioned and reasoned transitions", async () => {
  const record = await book(mainPatient, slot(day(1)), registrar);
  expectStatus(await changeAppointment(record, "reschedule", slot(day(2))), 400);
  const moved = expectStatus(await changeAppointment(record, "reschedule", {
    ...slot(day(2), "13:00", "13:30", { staffId: null }), reason: "Patient requested a new day.",
  }), 200);
  assert.equal(moved.staffId, null);
  assert.equal(moved.version, record.version + 1);
  expectStatus(await changeAppointment(record, "cancel", { reason: "Outdated revision." }), 409);
  expectStatus(await changeAppointment(moved, "no_show", { reason: "Patient was absent." }), 409);
  expectStatus(await schedule("POST", `appointments/${moved.id}/check-in`, { version: moved.version }), 409);
  const cancelled = expectStatus(await changeAppointment(moved, "cancel", { reason: "Patient requested cancellation." }), 200);
  assert.equal(cancelled.status, "cancelled");

  const unattended = await book(mainPatient, slot(day(3)), registrar);
  await db.query(`UPDATE appointment SET start_at = now() - interval '90 minutes',
    end_at = now() - interval '60 minutes', staff_id = NULL, clinician_user_id = NULL WHERE appointment_id = $1`, [unattended.id]);
  const noShow = expectStatus(await changeAppointment(unattended, "no_show", { reason: "Patient did not arrive." }), 200);
  assert.equal(noShow.status, "no_show");
});

test("concurrent appointment check-in reuses a single visit and ticket", async () => {
  expectStatus(await schedule("POST", `appointments/${booked.id}/check-in`, { version: 1 }, foreign), 404);
  const path = `appointments/${booked.id}/check-in`;
  const replies = await Promise.all([schedule("POST", path, { version: 1 }), schedule("POST", path, { version: 1 })]);
  const [first, second] = replies.map((reply) => expectStatus(reply, 200));
  assert.equal(first.appointment.status, "arrived");
  assert.equal(first.ticket.id, second.ticket.id);
  assert.equal(first.ticket.visitId, second.ticket.visitId);
  const { rows: [counts] } = await db.query(`SELECT
      (SELECT count(*)::int FROM visit WHERE appointment_id = $1) AS visits,
      (SELECT count(*)::int FROM queue_ticket WHERE visit_id = $2) AS tickets
  `, [booked.id, first.ticket.visitId]);
  assert.deepEqual(counts, { visits: 1, tickets: 1 });
  booked = first.appointment;
  expectStatus(await changeAppointment(booked, "complete", {}, doctor), 409);
});

test("call-next, skip and recall, service and completion honor roles and stale versions", async () => {
  const called = expectStatus(await schedule("POST", "queue/call-next", { departmentId: department.id }, registrar), 200);
  assert.equal(called.status, "called");
  assert.equal(called.patientId, mainPatient.id);
  expectStatus(await changeTicket(called, "start", {}, registrar), 403);
  expectStatus(await changeTicket(called, "skip"), 400);
  const skipped = expectStatus(await changeTicket(called, "skip", { reason: "Patient stepped away." }), 200);
  assert.equal(skipped.status, "skipped");
  expectStatus(await changeTicket(called, "start", {}, nurse), 409);
  const waiting = expectStatus(await changeTicket(skipped, "recall", {}, nurse), 200);
  assert.equal(waiting.status, "waiting");
  const recalled = expectStatus(await changeTicket(waiting, "call", {}, nurse), 200);
  const active = expectStatus(await changeTicket(recalled, "start", {}, nurse), 200);
  assert.equal(active.status, "in_service");
  expectStatus(await changeTicket(active, "complete", {}, registrar), 403);
  const done = expectStatus(await changeTicket(active, "complete", {}, doctor), 200);
  assert.equal(done.status, "done");
  expectStatus(await changeAppointment(booked, "complete", {}, registrar), 403);
  assert.equal(expectStatus(await changeAppointment(booked, "complete", {}, doctor), 200).status, "completed");
});

test("walk-in is repeatable and routing creates a destination ticket for the same visit", async () => {
  const person = await patient("Rowan");
  const input = { patientId: person.id, departmentId: department.id };
  const submissions = await Promise.all([schedule("POST", "walk-ins", input), schedule("POST", "walk-ins", input)]);
  const [first, second] = submissions.map((result) => expectStatus(result, 201));
  assert.equal(first.id, second.id);
  assert.equal(first.status, "waiting");
  expectStatus(await changeTicket(first, "route", { departmentId: department.id, reason: "Invalid same destination." }), 400);
  expectStatus(await changeTicket(first, "route", { departmentId: foreignDepartment.id, reason: "Foreign destination." }), 404);
  const routed = expectStatus(await changeTicket(first, "route", {
    departmentId: destination.id, reason: "Move to the next department.",
  }, admin), 200);
  assert.equal(routed.status, "routed");
  const queue = expectStatus(await schedule("GET", `queue?date=${day()}&departmentId=${destination.id}`), 200);
  const next = queue.tickets.find(({ patientId }) => patientId === person.id);
  assert.equal(next.visitId, first.visitId);
  assert.equal(next.status, "waiting");
  expectStatus(await changeTicket(next, "cancel", { reason: "Closed by another facility." }, foreign), 404);
  assert.equal(expectStatus(await changeTicket(next, "cancel", { reason: "Patient left the facility." }, admin), 200).status, "cancelled");
  const { rows } = await db.query("SELECT action, user_id FROM audit_log WHERE entity_id IN ($1, $2)", [first.id, next.id]);
  assert.ok(rows.some(({ action, user_id }) => action.startsWith("scheduling.") && user_id === admin.user.id));
});

test("a destination conflict leaves the source ticket and both visits intact", async () => {
  const person = await patient("Juniper");
  const source = expectStatus(await schedule("POST", "walk-ins", {
    patientId: person.id, departmentId: department.id,
  }), 201);
  const otherVisit = expectStatus(await schedule("POST", "walk-ins", {
    patientId: person.id, departmentId: destination.id,
  }), 201);
  assert.notEqual(otherVisit.visitId, source.visitId);
  expectStatus(await changeTicket(source, "route", {
    departmentId: destination.id, reason: "Patient needs the other service.",
  }), 409);
  const { tickets } = expectStatus(await schedule("GET", `queue?date=${day()}&departmentId=${department.id}`), 200);
  assert.equal(tickets.find(({ id }) => id === source.id).status, "waiting");
  const cancelled = await changeTicket(source, "cancel", { reason: "Duplicate request reconciled." });
  expectStatus(cancelled, 200);
});

test("concurrent call-next requests call different tickets in a department", async () => {
  const people = await Promise.all([patient("Clover"), patient("Alder")]);
  const tickets = await Promise.all(people.map(async ({ id }) => expectStatus(await schedule("POST", "walk-ins", {
    patientId: id, departmentId: department.id,
  }), 201)));
  const called = await Promise.all([registrar, nurse].map(async (actor) => expectStatus(await schedule(
    "POST", "queue/call-next", { departmentId: department.id }, actor,
  ), 200)));
  assert.deepEqual(new Set(called.map(({ id }) => id)), new Set(tickets.map(({ id }) => id)));
  assert.ok(called.every(({ status }) => status === "called"));
});

test("facility timezone aliases use the same daylight saving rules for booking and daily lists", async () => {
  const changeZone = (timezone) => request("PATCH", "identity/facility", {
    cookie: admin.cookie, body: { name: admin.user.facility.name, timezone },
  });
  expectStatus(await changeZone("PST"), 200);
  try {
    const date = `${Number(day().slice(0, 4)) + 1}-07-12`;
    const localMidnight = await book(mainPatient, slot(date, "00:15", "00:45"), admin);
    assert.equal(localMidnight.startAt, `${date}T07:15:00.000Z`);
    const { appointments } = expectStatus(await schedule("GET", `appointments?date=${date}`, undefined, admin), 200);
    assert.ok(appointments.some(({ id }) => id === localMidnight.id));
  } finally {
    expectStatus(await changeZone(zone), 200);
  }
});
