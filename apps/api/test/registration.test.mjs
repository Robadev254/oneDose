import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("registration");
const { request } = harness;
const password = "Registration-test-only-1949!";
const nationalId = "10293847";
const birthCertificate = "40715016";
const linkedConsent = { status: "granted", policyVersion: "registration-2026-v1" };

let client;
let receptionist;
let foreignReceptionist;
let nurse;
let changingPassword;
let selfPay;
let foreignPayer;

async function signIn(username) {
  const response = await request("POST", "auth/login", { body: { username, password } });
  return { user: expectStatus(response, 200), cookie: authCookie(response) };
}

function patients(method, subpath = "", body, actor = receptionist) {
  return request(method, `patients${subpath}`, { cookie: actor.cookie, body });
}

function profile(firstName, lastName, changes = {}) {
  return { firstName, lastName, dob: "1994-06-10", sex: "female", identityStatus: "verified", ...changes };
}

function duplicateProfile({ firstName, lastName, dob, nationalId, birthCertificate }) {
  return { firstName, lastName, dob, nationalId, birthCertificate };
}

async function create(body, actor) {
  return expectStatus(await patients("POST", "", body, actor), 201);
}

function update(patient, body) {
  return patients("PATCH", `/${patient.id}`, { ...body, version: patient.version });
}

function merge(source, target, reason = "Duplicate intake confirmed against facility records.") {
  return patients("POST", `/${source.id}/merge`, { targetId: target.id, reason, version: source.version });
}

before(async () => {
  client = await harness.start({
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    fixtures: async (database) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      const passwordHash = await hashPassword(password);
      await database.query("INSERT INTO facility (code, name) VALUES ('REGISTRATION-OTHER', 'Registration Test Clinic')");
      await database.query(`
        INSERT INTO app_user (facility_id, role_id, username, password_hash, must_change_password)
        SELECT f.facility_id, r.role_id, account.username, $1, account.must_change_password
        FROM (VALUES
          ('DEMO', 'registrar', 'registration_test_user', false),
          ('REGISTRATION-OTHER', 'registrar', 'registration_test_other_user', false),
          ('DEMO', 'nurse', 'registration_test_nurse', false),
          ('DEMO', 'registrar', 'registration_test_temporary', true)
        ) AS account(facility, role, username, must_change_password)
        JOIN facility f ON f.code = account.facility
        JOIN role r ON r.code = account.role
      `, [passwordHash]);
      const { rows: [otherPayer] } = await database.query(`
        INSERT INTO payer (facility_id, code, name, type)
        SELECT facility_id, 'FOREIGN-QA', 'Foreign test payer', 'corporate'
        FROM facility WHERE code = 'REGISTRATION-OTHER'
        RETURNING payer_id AS id
      `);
      foreignPayer = otherPayer.id;
    },
  });
  [receptionist, foreignReceptionist, nurse, changingPassword] = await Promise.all([
    signIn("registration_test_user"),
    signIn("registration_test_other_user"),
    signIn("registration_test_nurse"),
    signIn("registration_test_temporary"),
  ]);
  const localPayers = expectStatus(await patients("GET", "/payers"), 200);
  selfPay = localPayers.find((payer) => payer.type === "self").id;
});

after(harness.stop);

test("patient endpoints enforce a registrar session and the write request marker", async () => {
  expectStatus(await request("GET", "patients"), 401);
  const draft = profile("Guard", "Fixture");
  expectStatus(await patients("GET", "", undefined, nurse), 403);
  expectStatus(await patients("GET", "/payers", undefined, changingPassword), 403);
  expectStatus(await patients("POST", "/duplicates", duplicateProfile(draft), nurse), 403);
  expectStatus(await request("POST", "patients", { cookie: receptionist.cookie, body: draft, marker: false }), 403);
  expectStatus(await request("POST", "patients", {
    cookie: receptionist.cookie, body: draft, requestOrigin: "https://wrong-origin.invalid",
  }), 403);
  const directory = await patients("GET");
  expectStatus(directory, 200);
  assert.equal(directory.cacheControl, "no-store");
});

test("registration issues an MRN and preserves the profile, contacts, payer, and consent", async () => {
  const draft = profile("Fixture Bramble", "Registration One", {
    phone: "0711234567", address: "Synthetic Bramble Avenue", county: "Nairobi",
    nextOfKin: { name: "Synthetic Bramble Contact", relationship: "Sibling", phone: "0722345678" },
    payerId: selfPay, shaMemberNo: "705182609", consent: linkedConsent,
  });
  const created = await create(draft);
  assert.match(created.mrn, /^MRN-\d+$/);
  assert.equal(created.version, 1);
  assert.equal(created.status, "active");
  assert.equal(created.firstName, draft.firstName);
  assert.equal(created.lastName, draft.lastName);
  assert.equal(created.dob, draft.dob);
  assert.equal(created.address, draft.address);
  assert.equal(created.county, draft.county);
  assert.equal(created.phone, "+254711234567");
  assert.equal(created.payerId, selfPay);
  assert.equal(created.shaMemberNo, draft.shaMemberNo);
  assert.deepEqual(created.nextOfKin, { ...draft.nextOfKin, phone: "+254722345678" });
  assert.equal(created.consentHistory.length, 1);
  assert.equal(created.consentHistory[0].status, linkedConsent.status);
  assert.equal(created.consentHistory[0].policyVersion, linkedConsent.policyVersion);
  assert.ok(Number.isFinite(Date.parse(created.consentHistory[0].recordedAt)));

  assert.deepEqual(expectStatus(await patients("GET", `/${created.id}`), 200), created);
  const directory = expectStatus(await patients("GET", `?query=${created.mrn.toLowerCase()}`), 200);
  assert.deepEqual(directory.patients.map(({ id }) => id), [created.id]);
  assert.equal(directory.total, 1);
  assert.equal("shaMemberNo" in directory.patients[0], false);
});

test("temporary intake permits missing birth date and can be verified later", async () => {
  const draft = profile("Temporary", "Orchid Intake", { dob: null, sex: "unknown", identityStatus: "temporary" });
  const intake = await create(draft);
  assert.equal(intake.dob, null);
  assert.equal(intake.identityStatus, "temporary");
  const verified = expectStatus(await update(intake, {
    ...draft, firstName: "Verified", dob: "1999-11-04", identityStatus: "verified",
  }), 200);
  assert.equal(verified.identityStatus, "verified");
  assert.equal(verified.dob, "1999-11-04");
  assert.equal(verified.mrn, intake.mrn);
});

test("registration validates dates, identity status, phone, payer, and pagination", async () => {
  const draft = profile("Validation", "Fixture");
  for (const changes of [
    { dob: "1993-02-30" },
    { dob: "9999-01-01" },
    { dob: null },
    { sex: "unsupported" },
    { identityStatus: "unsupported" },
    { phone: "invalid phone" },
    { nextOfKin: { name: "Name", relationship: "" } },
    { payerId: foreignPayer },
    { facilityId: foreignReceptionist.user.facility.id },
  ]) {
    expectStatus(await patients("POST", "", { ...draft, ...changes }), 400);
  }
  expectStatus(await patients("GET", "?page=0"), 400);
  expectStatus(await patients("GET", "/not-a-uuid"), 400);
  expectStatus(await patients("GET", `/${randomUUID()}`), 404);
});

test("identifiers are encrypted, checked exactly, and excluded from API responses", async () => {
  const draft = profile("Encrypted", "Larkspur Fixture", { nationalId, birthCertificate });
  const created = await create(draft);
  assert.equal(created.hasNationalId, true);
  assert.equal(created.hasBirthCertificate, true);
  const { rows: [stored] } = await client.query(`
    SELECT national_id_ciphertext, national_id_fingerprint, birth_cert_ciphertext, birth_cert_fingerprint
    FROM patient WHERE patient_id = $1
  `, [created.id]);
  for (const bytes of Object.values(stored)) {
    assert(Buffer.isBuffer(bytes));
    assert(!bytes.includes(nationalId));
    assert(!bytes.includes(birthCertificate));
  }
  assert.notDeepEqual(stored.national_id_fingerprint, Buffer.from(nationalId));
  assert.notDeepEqual(stored.birth_cert_fingerprint, Buffer.from(birthCertificate));

  for (const identity of [{ nationalId }, { birthCertificate }]) {
    const unrelatedName = profile("Different", "Name Fixture", identity);
    const lookup = expectStatus(await patients("POST", "/duplicates", duplicateProfile(unrelatedName)), 200);
    assert(lookup.matches.some(({ patient, strength }) => patient.id === created.id && strength === "exact"));
    const conflict = expectStatus(await patients("POST", "", { ...unrelatedName, duplicateAcknowledged: true }), 409);
    assert.equal(conflict.code, "exact_duplicate");
    for (const result of [created, lookup, conflict]) {
      const encoded = JSON.stringify(result);
      assert(!encoded.includes(nationalId));
      assert(!encoded.includes(birthCertificate));
    }
  }

  const withoutIdentifierFields = profile(draft.firstName, draft.lastName, { address: "Synthetic updated address" });
  const updated = expectStatus(await update(created, withoutIdentifierFields), 200);
  assert.equal(updated.hasNationalId, true);
  assert.equal(updated.hasBirthCertificate, true);
  const cleared = expectStatus(await update(updated, { ...withoutIdentifierFields, nationalId: null }), 200);
  assert.equal(cleared.hasNationalId, false);
  assert.equal(cleared.hasBirthCertificate, true);
  const dbAfter = await client.query("SELECT national_id_ciphertext, national_id_fingerprint FROM patient WHERE patient_id = $1", [created.id]);
  assert.deepEqual(dbAfter.rows[0], { national_id_ciphertext: null, national_id_fingerprint: null });
});

test("possible matches require review and explicit acknowledgment", async () => {
  const draft = profile("Matching", "Dahlia Fixture");
  const first = await create(draft);
  const checked = expectStatus(await patients("POST", "/duplicates", duplicateProfile(draft)), 200);
  assert(checked.matches.some(({ patient, strength }) => patient.id === first.id && strength === "possible"));
  const refused = expectStatus(await patients("POST", "", draft), 409);
  assert.equal(refused.code, "possible_duplicate");
  const second = await create({ ...draft, duplicateAcknowledged: true });
  assert.notEqual(second.id, first.id);
  assert.notEqual(second.mrn, first.mrn);

  const excluded = expectStatus(await patients("POST", "/duplicates", { ...duplicateProfile(draft), excludePatientId: first.id }), 200);
  assert(!excluded.matches.some(({ patient }) => patient.id === first.id));
  assert(excluded.matches.some(({ patient }) => patient.id === second.id));
});

test("concurrent creates issue distinct MRNs and only one accepts an unreviewed duplicate", async () => {
  const independent = await Promise.all([
    create(profile("Iris", "Burgundy")),
    create(profile("Juniper", "Cobalt")),
    create(profile("Kelp", "Platinum")),
    create(profile("Lotus", "Verdigris")),
  ]);
  assert.equal(new Set(independent.map(({ mrn }) => mrn)).size, independent.length);
  const requestBody = profile("Racing", "Foxglove Fixture");
  const race = await Promise.all([patients("POST", "", requestBody), patients("POST", "", requestBody)]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(race.find(({ status }) => status === 409).body.code, "possible_duplicate");
});

test("optimistic edits retain consent history, supersede contacts, and reject stale writes", async () => {
  const draft = profile("Optimistic", "Marigold Fixture", {
    consent: linkedConsent,
    nextOfKin: { name: "Original synthetic contact", relationship: "Parent" },
  });
  const original = await create(draft);
  expectStatus(await patients("PATCH", `/${original.id}`, draft), 400);
  const revised = profile(draft.firstName, draft.lastName, {
    address: "New synthetic address",
    nextOfKin: { name: "Replacement synthetic contact", relationship: "Sibling" },
    consent: { status: "withdrawn", policyVersion: "registration-2026-v2" },
  });
  const updated = expectStatus(await update(original, revised), 200);
  assert.equal(updated.version, original.version + 1);
  assert.equal(updated.nextOfKin.name, revised.nextOfKin.name);
  assert.equal(updated.consentHistory.length, 2);
  assert.deepEqual(updated.consentHistory.map(({ status }) => status).sort(), ["granted", "withdrawn"]);
  expectStatus(await update(original, { ...revised, address: "Stale address" }), 409);
  const current = expectStatus(await patients("GET", `/${original.id}`), 200);
  assert.equal(current.address, revised.address);
  const { rows: [record] } = await client.query("SELECT consent_data_processing FROM patient WHERE patient_id=$1", [original.id]);
  assert.equal(record.consent_data_processing, false);
  const removed = expectStatus(await update(updated, { ...revised, nextOfKin: null, consent: undefined }), 200);
  assert.equal(removed.nextOfKin, null);
  assert.equal(removed.consentHistory.length, 2);
});

test("directory, reads, writes, duplicate review, payers, and merge enforce facility boundaries", async () => {
  const local = await create(profile("Local", "Tenant Tulip Fixture", { nationalId: "90612758" }));
  const remoteDraft = profile("Remote", "Tenant Violet Fixture", { nationalId: "90612758", payerId: foreignPayer });
  const review = expectStatus(await patients("POST", "/duplicates", duplicateProfile(remoteDraft), foreignReceptionist), 200);
  assert(!review.matches.some(({ patient }) => patient.id === local.id));
  const remote = await create(remoteDraft, foreignReceptionist);

  expectStatus(await patients("GET", `/${remote.id}`), 404);
  expectStatus(await patients("PATCH", `/${remote.id}`, { ...remoteDraft, payerId: selfPay, version: remote.version }), 404);
  expectStatus(await merge(local, remote), 404);
  expectStatus(await patients("GET", `/${local.id}`, undefined, foreignReceptionist), 404);
  const results = expectStatus(await patients("GET", `?query=${remote.mrn}`), 200);
  assert.deepEqual(results, { patients: [], total: 0 });
  const payers = expectStatus(await patients("GET", "/payers"), 200);
  assert(!payers.some(({ id }) => id === foreignPayer));
  expectStatus(await patients("POST", "", profile("Payer", "Boundary Fixture", { payerId: foreignPayer })), 400);
});

test("the patient search paginates deterministically with a stable total", async () => {
  await client.query(`
    INSERT INTO patient (facility_id,mrn,first_name,last_name,dob,sex)
    SELECT $1,'QA-PAGE-' || n, 'Fixture ' || lpad(n::text,2,'0'), 'PageWisteria', '1988-01-01', 'unknown'
    FROM generate_series(1,26) AS n
  `, [receptionist.user.facility.id]);
  const first = expectStatus(await patients("GET", "?query=pagewisteria&page=1"), 200);
  const second = expectStatus(await patients("GET", "?query=pagewisteria&page=2"), 200);
  const third = expectStatus(await patients("GET", "?query=pagewisteria&page=3"), 200);
  assert.equal(first.total, 26);
  assert.equal(second.total, 26);
  assert.deepEqual(third, { patients: [], total: 26 });
  assert.equal(first.patients.length, 25);
  assert.equal(second.patients.length, 1);
  assert.equal(new Set([...first.patients, ...second.patients].map(({ id }) => id)).size, 26);
});

test("merging an unused duplicate keeps the historical record and rejects further aliasing", async () => {
  const sourceDraft = profile("Duplicate", "Ivy Merge Fixture", {
    consent: linkedConsent,
    nextOfKin: { name: "Synthetic Historical Contact", relationship: "Sibling" },
  });
  const source = await create(sourceDraft);
  const target = await create({ ...sourceDraft, duplicateAcknowledged: true });
  const intermediate = await create(profile("Alternate", "Ivy Merge Fixture"));
  expectStatus(await merge(source, source), 400);
  const tempTarget = await create(profile("Unverified", "Ivy Merge Fixture", { identityStatus: "temporary", dob: null }));
  expectStatus(await merge(source, tempTarget), 409);
  const merged = expectStatus(await merge(source, target), 200);
  assert.equal(merged.id, source.id);
  assert.equal(merged.mrn, source.mrn);
  assert.equal(merged.status, "merged");
  assert.equal(merged.mergedInto, target.id);
  assert.equal(merged.version, source.version + 1);
  assert.equal(merged.nextOfKin.name, sourceDraft.nextOfKin.name);
  assert.equal(merged.consentHistory.length, 1);
  assert.deepEqual(expectStatus(await patients("GET", `/${source.id}`), 200), merged);
  assert.equal(expectStatus(await patients("GET", `/${target.id}`), 200).status, "active");
  expectStatus(await merge(source, target), 409);
  expectStatus(await merge(target, intermediate), 409);
  expectStatus(await merge(intermediate, source), 409);
  expectStatus(await update(merged, sourceDraft), 409);
});

test("merge refuses records linked to appointments, visits, or allergies", async () => {
  const target = await create(profile("Kept", "Linked Camellia Fixture"));
  const linkedVisit = await create(profile("Visit", "Linked Camellia Fixture"));
  const linkedAppointment = await create(profile("Appointment", "Linked Camellia Fixture"));
  const linkedAllergy = await create(profile("Allergy", "Linked Camellia Fixture"));
  const facility = receptionist.user.facility.id;
  await client.query(`
    INSERT INTO visit (facility_id,patient_id,visit_no,type) VALUES ($1,$2,'REG-QA-VISIT','opd')
  `, [facility, linkedVisit.id]);
  const { rows: [staff] } = await client.query(`
    INSERT INTO staff (facility_id,user_id,department_id,display_name,cadre)
    SELECT $1, $2, d.department_id, 'Synthetic staff fixture', 'registrar'
    FROM department d WHERE d.facility_id=$1 AND d.name='Outpatient'
    RETURNING staff_id, department_id
  `, [facility, receptionist.user.id]);
  await client.query(`
    INSERT INTO appointment (facility_id,patient_id,staff_id,department_id,start_at,end_at)
    VALUES ($1,$2,$3,$4,'2040-01-01 08:00+03','2040-01-01 09:00+03')
  `, [facility, linkedAppointment.id, staff.staff_id, staff.department_id]);
  await client.query("INSERT INTO allergy (facility_id,patient_id,substance) VALUES ($1,$2,'Synthetic test substance')", [facility, linkedAllergy.id]);
  for (const source of [linkedVisit, linkedAppointment, linkedAllergy]) {
    expectStatus(await merge(source, target), 409);
    assert.equal(expectStatus(await patients("GET", `/${source.id}`), 200).status, "active");
  }
});

test("merge rejects conflicting verified identifiers on the source and target", async () => {
  for (const [kind, sourceNumber, targetNumber] of [
    ["nationalId", "23691485", "98416273"],
    ["birthCertificate", "71968423", "62371849"],
  ]) {
    const source = await create(profile("Source Fixture", `Identity ${kind}`, { [kind]: sourceNumber }));
    const target = await create(profile("Target Fixture", `Identity ${kind}`, {
      [kind]: targetNumber, duplicateAcknowledged: true,
    }));
    expectStatus(await merge(source, target), 409);
    assert.equal(expectStatus(await patients("GET", `/${source.id}`), 200).status, "active");
    assert.equal(expectStatus(await patients("GET", `/${target.id}`), 200).status, "active");
  }
});

test("registration audit entries link actors to records without retaining private data", async () => {
  const draft = profile("AuditCottonwood", "Registration Fixture", {
    phone: "+254711228899", address: "Synthetic privacy fixture address",
    nationalId: "10671438", birthCertificate: "34619768", shaMemberNo: "66008521",
    nextOfKin: { name: "ConfidentialFixtureContact", relationship: "Sibling" }, consent: linkedConsent,
  });
  const created = await create(draft);
  expectStatus(await patients("GET", `/${created.id}`), 200);
  expectStatus(await patients("POST", "/duplicates", duplicateProfile(draft)), 200);
  expectStatus(await patients("GET", "?query=AuditCottonwood"), 200);
  const { rows } = await client.query(`
    SELECT user_id, patient_id, action, details FROM audit_log
    WHERE facility_id=$1 AND user_id=$2 AND action LIKE 'patient.%'
  `, [receptionist.user.facility.id, receptionist.user.id]);
  for (const action of ["patient.registered", "patient.viewed", "patient.consent_recorded"]) {
    assert(rows.some((record) => record.action === action && record.patient_id === created.id && record.user_id === receptionist.user.id));
  }
  assert(rows.some((record) => record.action === "patient.duplicate_checked"));
  assert(rows.some((record) => record.action === "patient.directory_viewed"));
  const encoded = JSON.stringify(rows);
  for (const value of [draft.firstName, draft.phone, draft.address, draft.nationalId, draft.birthCertificate, draft.shaMemberNo, draft.nextOfKin.name]) {
    assert(!encoded.includes(value));
  }
});
