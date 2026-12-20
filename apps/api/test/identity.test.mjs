import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";

const harness = createHttpTestHarness("identity");
const { databaseCommand, request } = harness;
const testPassword = "Identity-tests-only-1975!";
const nextPassword = "Identity-tests-only-1993!";
const adminUsername = "identity_test_admin";
const otherAdminUsername = "identity_test_other_admin";
const timezone = "Africa/Nairobi";

let client;
let admin;
let otherAdmin;
let smtp;
const mail = [];

async function startMailCapture() {
  smtp = createServer((socket) => {
    let buffer = "";
    let recipient = "";
    let message = null;
    socket.setEncoding("utf8");
    socket.write("220 OneDose test mail\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        if (message !== null) {
          if (line !== ".") message.push(line);
          else {
            mail.push({ recipient, text: message.join("\r\n").replace(/=\r\n/g, "") });
            message = null;
            socket.write("250 Message captured\r\n");
          }
        } else if (/^RCPT TO:/i.test(line)) {
          recipient = /^RCPT TO:<([^>]+)>/i.exec(line)?.[1] ?? "";
          socket.write("250 Recipient accepted\r\n");
        } else if (line === "DATA") {
          message = [];
          socket.write("354 End with a dot\r\n");
        } else if (line === "QUIT") {
          socket.end("221 Goodbye\r\n");
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
  }).listen(0, "127.0.0.1");
  await once(smtp, "listening");
  return `smtp://127.0.0.1:${smtp.address().port}`;
}

function requestReset(email, options = {}) {
  return request("POST", "auth/password/reset-request", { body: { email }, ...options });
}

function resetPassword(token, newPassword = nextPassword) {
  return request("POST", "auth/password/reset", { body: { token, newPassword } });
}

async function deliveredLink(email, index = 0) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const links = mail.filter(({ recipient }) => recipient === email)
      .map(({ text }) => /http:\/\/localhost:5173\/reset-password#[A-Za-z0-9_-]{43}/.exec(text)?.[0]).filter(Boolean);
    if (links[index]) return new URL(links[index]).hash.slice(1);
    await sleep(30);
  }
  assert.fail("Expected a password reset link at the fixture mailbox.");
}

function bootstrap(username, facility) {
  return databaseCommand("admin", {
    ONEDOSE_ADMIN_USERNAME: username,
    ONEDOSE_ADMIN_FACILITY: facility,
    ONEDOSE_ADMIN_PASSWORD: testPassword,
  });
}

function loginRequest(username, password = testPassword) {
  return request("POST", "auth/login", { body: { username, password } });
}

async function signIn(username, password = testPassword) {
  const response = await loginRequest(username, password);
  const user = expectStatus(response, 200);
  assert.deepEqual(Object.keys(user).sort(), ["facility", "id", "mustChangePassword", "permissions", "role", "username"]);
  return { cookie: authCookie(response), user };
}

function adminRequest(method, path, body) {
  return request(method, `identity/${path}`, { cookie: admin.cookie, body });
}

async function addStaff(username, role = "nurse", recoveryEmail) {
  return expectStatus(await adminRequest("POST", "users", { username, role, password: testPassword, recoveryEmail }), 201);
}

async function changePasswordAndSignIn(username, password = testPassword) {
  const session = await signIn(username, password);
  expectStatus(await request("POST", "auth/password", {
    cookie: session.cookie,
    body: { currentPassword: password, newPassword: nextPassword },
  }), 204);
  return signIn(username, nextPassword);
}

before(async () => {
  const smtpUrl = await startMailCapture();
  client = await harness.start({ overrides: { SMTP_URL: smtpUrl, MAIL_FROM: "onedose@example.test" }, fixtures: async (database) => {
    await bootstrap(adminUsername, "DEMO");
    await database.query("INSERT INTO facility (code, name) VALUES ($1, $2)", ["IDENTITY-OTHER", "Other Test Hospital"]);
    await bootstrap(otherAdminUsername, "IDENTITY-OTHER");
  } });
  admin = await signIn(adminUsername);
  otherAdmin = await signIn(otherAdminUsername);
});

after(async () => {
  await harness.stop();
  if (smtp) await new Promise(resolve => smtp.close(resolve));
});

test("health and readiness are public while authenticated routes reject anonymous callers", async () => {
  assert.equal(expectStatus(await request("GET", "health"), 200).status, "ok");
  assert.equal(expectStatus(await request("GET", "ready"), 200).status, "ready");
  expectStatus(await request("GET", "auth/me"), 401);
  expectStatus(await request("GET", "identity/users"), 401);
  expectStatus(await request("GET", "auth/me", { cookie: `${admin.cookie}; ${admin.cookie}` }), 401);
  const response = await request("GET", "auth/me", { cookie: admin.cookie });
  assert.equal(response.cacheControl, "no-store");
  const session = expectStatus(response, 200);
  assert.deepEqual(session, admin.user);
  assert.equal(session.role, "admin");
  assert(session.permissions.includes("admin"));
  assert.equal(session.facility.timezone, timezone);
  assert.equal(session.mustChangePassword, false);
  const { rows } = await client.query("SELECT token_hash FROM identity_session WHERE user_id = $1", [session.id]);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].token_hash, admin.cookie.split("=")[1], "Opaque session tokens must be stored by digest.");
});

test("write requests require the application marker and an allowed browser origin", async () => {
  const body = { username: adminUsername, password: testPassword };
  expectStatus(await request("POST", "auth/login", { body, marker: false }), 403);
  expectStatus(await request("POST", "auth/login", { body, requestOrigin: "http://localhost:5174" }), 403);
  expectStatus(await request("POST", "auth/logout", { cookie: admin.cookie, marker: false }), 403);
  expectStatus(await request("GET", "auth/me", { cookie: admin.cookie }), 200);
});

test("temporary staff credentials require a valid password change before protected access", async () => {
  const staff = await addStaff("identity_test_temporary");
  assert.equal(staff.mustChangePassword, true);
  const temporary = await signIn(staff.username.toUpperCase());
  assert.equal(temporary.user.username, staff.username);
  assert.equal(temporary.user.mustChangePassword, true);
  expectStatus(await request("GET", "auth/me", { cookie: temporary.cookie }), 200);
  expectStatus(await request("GET", "identity/users", { cookie: temporary.cookie }), 403);
  expectStatus(await request("POST", "auth/password", {
    cookie: temporary.cookie,
    body: { currentPassword: testPassword, newPassword: "short" },
  }), 400);
  expectStatus(await request("POST", "auth/password", {
    cookie: temporary.cookie,
    body: { currentPassword: "Incorrect-test-only-71!", newPassword: nextPassword },
  }), 400);
  expectStatus(await request("POST", "auth/password", {
    cookie: temporary.cookie,
    body: { currentPassword: testPassword, newPassword: nextPassword },
  }), 204);
  expectStatus(await request("GET", "auth/me", { cookie: temporary.cookie }), 401);
  expectStatus(await loginRequest(staff.username), 401);
  const updated = await signIn(staff.username, nextPassword);
  assert.equal(updated.user.mustChangePassword, false);
  assert.equal(updated.user.role, "nurse");
  assert(updated.user.permissions.includes("ehr"));
  expectStatus(await request("GET", "identity/users", { cookie: updated.cookie }), 403);
  expectStatus(await request("PATCH", "identity/facility", {
    cookie: updated.cookie, body: { name: "Unauthorized", timezone },
  }), 403);
  assert.equal(expectStatus(await adminRequest("GET", `users?query=${staff.username}`), 200).users[0].mustChangePassword, false);
});

test("three consecutive failures require a reset, revoke sessions and use generic sign-in errors", async () => {
  const email = "identity-lock@example.test";
  const staff = await addStaff("identity_test_lock", "nurse", email);
  const session = await signIn(staff.username);
  const unknown = expectStatus(await loginRequest("identity_test_missing", "Incorrect-test-only-71!"), 401);
  for (let attempt = 0; attempt < 2; attempt++) {
    const error = expectStatus(await loginRequest(staff.username, "Incorrect-test-only-71!"), 401);
    assert.deepEqual(error, unknown);
  }
  await signIn(staff.username);
  const attempts = await Promise.all(Array.from({ length: 3 }, () => loginRequest(staff.username, "Incorrect-test-only-71!")));
  for (const attempt of attempts) assert.deepEqual(expectStatus(attempt, 401), unknown);
  assert.deepEqual(expectStatus(await loginRequest(staff.username), 401), unknown);
  expectStatus(await request("GET", "auth/me", { cookie: session.cookie }), 401);
  const list = expectStatus(await adminRequest("GET", `users?query=${staff.username}`), 200);
  assert.equal(list.users[0].passwordResetRequired, true);
  const audit = expectStatus(await adminRequest("GET", "audit"), 200);
  assert(audit.entries.some((entry) => entry.action === "auth.lock" && entry.entityId === staff.id));
  assert(audit.entries.some((entry) => entry.action === "auth.login_failed" && entry.entityId === staff.id && entry.username === null));

  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { status: "active" }), 200);
  expectStatus(await loginRequest(staff.username), 401);

  const missing = expectStatus(await requestReset("not-registered@example.test"), 204);
  assert.deepEqual(expectStatus(await requestReset(email.toUpperCase()), 204), missing);
  const token = await deliveredLink(email);
  const { rows: [saved] } = await client.query("SELECT token_hash FROM identity_password_reset WHERE user_id=$1", [staff.id]);
  assert(saved.token_hash === createHash("sha256").update(token).digest("hex"), "Persist only the reset-link digest.");
  const responses = await Promise.all([resetPassword(token), resetPassword(token)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [204, 400]);
  expectStatus(await loginRequest(staff.username), 401);
  assert.equal((await signIn(staff.username, nextPassword)).user.mustChangePassword, false);
  assert.equal((await client.query("SELECT 1 FROM identity_password_reset WHERE user_id=$1", [staff.id])).rowCount, 0);
});

test("manual administrative locks invalidate issued links and prevent self-service unlock", async () => {
  const email = "identity-manual-lock@example.test";
  const staff = await addStaff("identity_test_manual_lock", "nurse", email);
  const session = await signIn(staff.username);
  expectStatus(await requestReset(email), 204);
  const token = await deliveredLink(email);
  const locked = expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { status: "locked" }), 200);
  assert.equal(locked.status, "locked");
  expectStatus(await request("GET", "auth/me", { cookie: session.cookie }), 401);
  expectStatus(await loginRequest(staff.username), 401);
  expectStatus(await resetPassword(token), 400);
});

test("recovery rejects expired links and revokes links after email changes", async () => {
  const email = "identity-expired@example.test";
  const replacement = "identity-address@example.test";
  const staff = await addStaff("identity_test_reset_expired", "nurse", email);
  assert.equal(staff.recoveryEmail, email);
  expectStatus(await requestReset(email, { marker: false }), 403);
  expectStatus(await requestReset(email, { requestOrigin: "http://localhost:5174" }), 403);
  expectStatus(await requestReset("invalid-address"), 400);
  expectStatus(await requestReset(email), 204);
  const first = await deliveredLink(email);
  await client.query("UPDATE identity_password_reset SET expires_at=now()-interval '1 second' WHERE user_id=$1", [staff.id]);
  expectStatus(await resetPassword(first), 400);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { recoveryEmail: replacement.toUpperCase() }), 200);
  expectStatus(await requestReset(replacement), 204);
  const second = await deliveredLink(replacement);
  expectStatus(await resetPassword(second, testPassword), 400);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { recoveryEmail: null }), 200);
  expectStatus(await resetPassword(second), 400);
  expectStatus(await loginRequest(staff.username), 200);
});

test("role changes, disabling, and temporary password resets invalidate existing sessions", async () => {
  const staff = await addStaff("identity_test_access");
  const firstSession = await changePasswordAndSignIn(staff.username);
  const secondSession = await signIn(staff.username, nextPassword);
  assert.notEqual(firstSession.cookie, secondSession.cookie);

  const doctor = expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { role: "doctor" }), 200);
  assert.equal(doctor.role, "doctor");
  expectStatus(await request("GET", "auth/me", { cookie: firstSession.cookie }), 401);
  expectStatus(await request("GET", "auth/me", { cookie: secondSession.cookie }), 401);
  const doctorSession = await signIn(staff.username, nextPassword);
  assert(doctorSession.user.permissions.includes("reports"));

  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { status: "disabled" }), 200);
  expectStatus(await request("GET", "auth/me", { cookie: doctorSession.cookie }), 401);
  expectStatus(await loginRequest(staff.username, nextPassword), 401);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { status: "active" }), 200);
  const reactivated = await signIn(staff.username, nextPassword);

  const reset = expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { password: testPassword }), 200);
  assert.equal(reset.mustChangePassword, true);
  expectStatus(await request("GET", "auth/me", { cookie: reactivated.cookie }), 401);
  expectStatus(await loginRequest(staff.username, nextPassword), 401);
  assert.equal((await signIn(staff.username)).user.mustChangePassword, true);
});

test("staff administration validates input and protects bootstrap administrator accounts", async () => {
  await assert.rejects(bootstrap("identity_test_second_admin", "DEMO"));
  expectStatus(await adminRequest("PATCH", `users/${admin.user.id}`, { status: "disabled" }), 403);
  for (const role of ["admin", "patient", "unknown-role"]) {
    expectStatus(await adminRequest("POST", "users", { username: "identity_test_bad_role", role, password: testPassword }), 400);
  }
  expectStatus(await adminRequest("POST", "users", { username: "invalid username", role: "nurse", password: testPassword }), 400);
  const staff = await addStaff("identity_test_duplicate");
  expectStatus(await adminRequest("POST", "users", { username: staff.username.toUpperCase(), role: "nurse", password: testPassword }), 409);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { role: "admin" }), 400);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { status: "made-up" }), 400);
  expectStatus(await adminRequest("PATCH", "users/invalid-id", { status: "active" }), 400);
  expectStatus(await adminRequest("GET", "users?page=0"), 400);
  assert.deepEqual(expectStatus(await adminRequest("GET", `users?query=${staff.username}&page=2`), 200), { users: [], total: 1 });
  const roles = expectStatus(await adminRequest("GET", "roles"), 200);
  assert(roles.some((entry) => entry.code === "doctor" && entry.permissions.includes("ehr")));
});

test("deleting a user revokes every session and preserves staff and audit references", async () => {
  const staff = await addStaff("identity_test_deleted");
  const first = await changePasswordAndSignIn(staff.username);
  const second = await signIn(staff.username, nextPassword);
  const { rowCount } = await client.query(`
    INSERT INTO staff (facility_id, user_id, department_id, display_name, cadre)
    SELECT facility_id, $1, department_id, 'Deleted Test Staff', 'Nurse'
    FROM department WHERE facility_id=$2 AND name='General ward'
  `, [staff.id, admin.user.facility.id]);
  assert.equal(rowCount, 1);

  const path = `users/${staff.id}`;
  const reason = "Employment ended.";
  const attempts = await Promise.all([
    adminRequest("DELETE", path, { reason: `  ${reason}  ` }),
    adminRequest("DELETE", path, { reason }),
  ]);
  for (const response of attempts) expectStatus(response, 204);
  expectStatus(await request("GET", "auth/me", { cookie: first.cookie }), 401);
  expectStatus(await request("GET", "auth/me", { cookie: second.cookie }), 401);
  expectStatus(await loginRequest(staff.username, nextPassword), 401);
  expectStatus(await adminRequest("PATCH", path, { status: "active", password: testPassword }), 404);
  expectStatus(await adminRequest("POST", "users", {
    username: staff.username.toUpperCase(), role: "nurse", password: testPassword,
  }), 409);
  assert.deepEqual(expectStatus(await adminRequest("GET", `users?query=${staff.username}`), 200), { users: [], total: 0 });

  const audit = expectStatus(await adminRequest("GET", `audit?userId=${staff.id}`), 200);
  const deletions = audit.entries.filter((entry) => entry.action === "identity.user_deleted");
  assert.equal(deletions.length, 1);
  assert.equal(deletions[0].userId, admin.user.id);
  assert.equal(deletions[0].entityId, staff.id);
  assert.equal(deletions[0].deletionReason, reason);
  assert.equal(deletions[0].deletionUsername, staff.username);
  assert(audit.entries.some((entry) => entry.action === "auth.login" && entry.username === staff.username));
  const { rows: [retained] } = await client.query(`
    SELECT u.status, u.deleted_at, u.password_hash, s.user_id AS staff_user_id
    FROM app_user u JOIN staff s USING (facility_id, user_id) WHERE u.user_id=$1
  `, [staff.id]);
  assert.equal(retained.status, "disabled");
  assert(retained.deleted_at instanceof Date);
  assert.equal(retained.password_hash, null);
  assert.equal(retained.staff_user_id, staff.id);
  assert.equal((await client.query("SELECT 1 FROM identity_session WHERE user_id=$1", [staff.id])).rowCount, 0);
});

test("account deletion requires administrator access, a reason, and an application request", async () => {
  const staff = await addStaff("identity_test_delete_guard");
  const staffSession = await changePasswordAndSignIn(staff.username);
  const path = `identity/users/${staff.id}`;
  const body = { reason: "Duplicate staff account." };
  expectStatus(await request("DELETE", path, { body }), 401);
  expectStatus(await request("DELETE", path, { cookie: staffSession.cookie, body }), 403);
  expectStatus(await request("DELETE", path, { cookie: admin.cookie, body, marker: false }), 403);
  expectStatus(await request("DELETE", path, { cookie: admin.cookie, body, requestOrigin: "http://localhost:5174" }), 403);
  expectStatus(await adminRequest("DELETE", `users/${admin.user.id}`, body), 403);
  expectStatus(await adminRequest("DELETE", "users/invalid-id", body), 400);
  for (const invalidBody of [
    {}, { reason: "   " }, { reason: "a".repeat(501) }, { reason: "\u0000" }, { reason: "Reason", unexpected: true },
  ]) {
    expectStatus(await request("DELETE", path, { cookie: admin.cookie, body: invalidBody }), 400);
  }
  expectStatus(await request("GET", "auth/me", { cookie: staffSession.cookie }), 200);
});

test("administration limits user lists, edits, audit entries, and facility data to the current facility", async () => {
  const foreign = expectStatus(await request("POST", "identity/users", {
    cookie: otherAdmin.cookie,
    body: { username: "identity_test_foreign", role: "nurse", password: testPassword },
  }), 201);
  assert.deepEqual(expectStatus(await adminRequest("GET", `users?query=${foreign.username}`), 200), { users: [], total: 0 });
  expectStatus(await adminRequest("PATCH", `users/${foreign.id}`, { status: "disabled" }), 404);
  expectStatus(await adminRequest("DELETE", `users/${foreign.id}`, { reason: "Cross-facility test." }), 404);
  const otherFacility = expectStatus(await request("GET", "identity/facility", { cookie: otherAdmin.cookie }), 200);
  assert.equal(otherFacility.name, "Other Test Hospital");
  assert.notEqual(otherFacility.id, admin.user.facility.id);

  const facility = expectStatus(await adminRequest("GET", "facility"), 200);
  assert.deepEqual(facility, admin.user.facility);
  const updated = { name: "OneDose Identity Test Hospital", timezone: "Africa/Kampala" };
  assert.deepEqual(expectStatus(await adminRequest("PATCH", "facility", updated), 200), { id: facility.id, ...updated });
  expectStatus(await adminRequest("PATCH", "facility", { name: "Invalid", timezone: "No/Such_Zone" }), 400);
  assert.deepEqual(expectStatus(await adminRequest("GET", "facility"), 200), { id: facility.id, ...updated });
  assert.deepEqual(expectStatus(await request("GET", "identity/facility", { cookie: otherAdmin.cookie }), 200), otherFacility);
  assert.deepEqual(expectStatus(await adminRequest("GET", `audit?userId=${otherAdmin.user.id}`), 200), { entries: [], total: 0 });
});

test("audit search exposes the responsible user and records identity activity without secrets", async () => {
  const staff = await addStaff("identity_test_audit");
  await changePasswordAndSignIn(staff.username);
  expectStatus(await adminRequest("PATCH", `users/${staff.id}`, { role: "doctor" }), 200);
  const adminAudit = expectStatus(await adminRequest("GET", `audit?userId=${admin.user.id}`), 200);
  assert(adminAudit.entries.some((entry) => entry.action === "identity.user_created" && entry.username === adminUsername && entry.entityId === staff.id));
  assert(adminAudit.entries.some((entry) => entry.action === "identity.user_updated" && entry.username === adminUsername && entry.entityId === staff.id));
  assert(adminAudit.entries.every((entry) => entry.userId === admin.user.id ||
    (entry.entity === "app_user" && entry.entityId === admin.user.id)));
  const staffAudit = expectStatus(await adminRequest("GET", `audit?userId=${staff.id}`), 200);
  assert(staffAudit.entries.some((entry) => entry.action === "identity.user_created" && entry.username === adminUsername));
  assert(staffAudit.entries.some((entry) => entry.action === "auth.password_changed" && entry.username === staff.username));
  assert(staffAudit.entries.some((entry) => entry.action === "auth.login" && entry.username === staff.username));
  assert(!JSON.stringify([adminAudit, staffAudit]).includes(testPassword));
  assert(!JSON.stringify([adminAudit, staffAudit]).includes(nextPassword));

  const { rows: [patient] } = await client.query("SELECT patient_id FROM patient WHERE facility_id = $1 AND mrn = 'DEMO-0001'", [admin.user.facility.id]);
  await client.query(`
    INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id)
    VALUES ($1, $2, $3, 'patient.viewed', 'patient', $3)
  `, [admin.user.facility.id, admin.user.id, patient.patient_id]);
  const patientAudit = expectStatus(await adminRequest("GET", `audit?patientId=${patient.patient_id}`), 200);
  assert.equal(patientAudit.total, 1);
  assert.equal(patientAudit.entries[0].patientId, patient.patient_id);
  assert.equal(patientAudit.entries[0].userId, admin.user.id);
  const foreignPatientAudit = await request("GET", `identity/audit?patientId=${patient.patient_id}`, { cookie: otherAdmin.cookie });
  assert.deepEqual(expectStatus(foreignPatientAudit, 200), { entries: [], total: 0 });
});

test("sign-out removes the current cookie and revokes only that session", async () => {
  const first = await signIn(adminUsername);
  const second = await signIn(adminUsername);
  const logout = await request("POST", "auth/logout", { cookie: first.cookie });
  expectStatus(logout, 204);
  assert.equal(logout.cookies.length, 1);
  assert.match(logout.cookies[0], /;\s*(?:Max-Age=0|Expires=Thu, 01 Jan 1970)/i);
  expectStatus(await request("GET", "auth/me", { cookie: first.cookie }), 401);
  expectStatus(await request("GET", "auth/me", { cookie: second.cookie }), 200);
});

test("idle and absolute session expiration both require signing in again", async () => {
  const staff = await addStaff("identity_test_expiration");
  const idle = await changePasswordAndSignIn(staff.username);
  await client.query(`
    UPDATE identity_session SET created_at = now() - interval '1 hour', last_seen_at = now() - interval '1 hour'
    WHERE user_id = $1
  `, [staff.id]);
  expectStatus(await request("GET", "auth/me", { cookie: idle.cookie }), 401);

  const expired = await signIn(staff.username, nextPassword);
  await client.query(`
    UPDATE identity_session SET created_at = now() - interval '9 hours',
      last_seen_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute'
    WHERE user_id = $1
  `, [staff.id]);
  expectStatus(await request("GET", "auth/me", { cookie: expired.cookie }), 401);
});

test("the client login bucket enforces the limit and resets after the window", async () => {
  const bucket = await client.query("UPDATE identity_rate_bucket SET attempts=59,expires_at=now()+interval '1 minute' WHERE bucket_key LIKE 'login-client:%'");
  assert.equal(bucket.rowCount, 1);
  await signIn(adminUsername);
  expectStatus(await loginRequest(adminUsername), 429);
  await client.query("UPDATE identity_rate_bucket SET expires_at=now()-interval '1 second' WHERE bucket_key LIKE 'login-client:%'");
  await signIn(adminUsername);
});

test("the owner can provision recovery email for a protected bootstrap administrator", async () => {
  const email = "identity-bootstrap@example.test";
  await databaseCommand("admin-email", {
    ONEDOSE_ADMIN_USERNAME: otherAdminUsername, ONEDOSE_ADMIN_FACILITY: "IDENTITY-OTHER", ONEDOSE_ADMIN_EMAIL: email,
  });
  expectStatus(await request("GET", "auth/me", { cookie: otherAdmin.cookie }), 401);
  otherAdmin = await signIn(otherAdminUsername);
  const { users } = expectStatus(await request("GET", `identity/users?query=${otherAdminUsername}`,
    { cookie: otherAdmin.cookie }), 200);
  assert.equal(users[0].recoveryEmail, email);
  expectStatus(await adminRequest("POST", "users", {
    username: "identity_duplicate_recovery", role: "nurse", password: testPassword, recoveryEmail: email.toUpperCase(),
  }), 409);
});

test("reset endpoints and authenticated password changes are independently rate-limited", async () => {
  const email = "identity-rate@example.test";
  const staff = await addStaff("identity_test_recovery_rate", "nurse", email);
  const cookie = (await signIn(staff.username)).cookie;
  const emailDigest = createHash("sha256").update(email).digest("hex");
  await client.query("DELETE FROM identity_rate_bucket WHERE bucket_key LIKE 'reset-%'");
  const issueTimes = 3;
  for (let i = 0; i < issueTimes; i++) {
    expectStatus(await requestReset(email), 204);
    await deliveredLink(email, i);
    await client.query("UPDATE identity_rate_bucket SET expires_at=now()-interval '1 second' WHERE bucket_key=$1",
      [`reset-link-cooldown:${emailDigest}`]);
  }
  expectStatus(await requestReset(email), 204);
  for (let i = 4; i < 10; i++) expectStatus(await requestReset(email), 204);
  expectStatus(await requestReset(email), 429);
  const { rows: [tokens] } = await client.query("SELECT count(*)::int AS total FROM identity_password_reset WHERE user_id=$1", [staff.id]);
  assert.equal(tokens.total, issueTimes);

  for (let i = 0; i < 10; i++) expectStatus(await resetPassword("x".repeat(43)), 400);
  expectStatus(await resetPassword("x".repeat(43)), 429);
  const change = () => request("POST", "auth/password", {
    cookie, body: { currentPassword: "incorrect", newPassword: nextPassword },
  });
  for (let i = 0; i < 5; i++) expectStatus(await change(), 400);
  expectStatus(await change(), 429);
});
