import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { authCookie, createHttpTestHarness, expectStatus } from "./http-test-harness.mjs";
import { readApiConfig } from "../dist/common/api-config.js";
import { Database } from "../dist/common/database.js";

const suite = createHttpTestHarness("security");
const origin = "https://onedose.example.test";
const headers = { host: "onedose.example.test", "x-forwarded-proto": "https", "x-forwarded-for": "192.0.2.21" };
const password = "Security-test-only-4059!";
let database;
let cookie;

function request(method, path, options = {}) {
  return suite.request(method, path, {
    requestOrigin: origin, ...options, headers: { ...headers, ...options.headers },
  });
}

before(async () => {
  database = await suite.start({
    restrictedRuntime: true,
    overrides: { REGISTRATION_DATA_KEY: randomBytes(32).toString("hex") },
    apiOverrides: { NODE_ENV: "production", NODE_DEBUG: "", WEB_URL: origin, API_RATE_LIMIT_PER_MINUTE: "36" },
    readyHeaders: headers,
    fixtures: async (connection) => {
      const { hashPassword } = await import("../dist/modules/identity/password.js");
      await connection.query(`
        INSERT INTO app_user (facility_id, role_id, username, password_hash)
        SELECT facility_id, role_id, 'security_admin', $1
        FROM facility CROSS JOIN role WHERE facility.code='DEMO' AND role.code='admin'
      `, [await hashPassword(password)]);
    },
  });
});

after(suite.stop);

test("configuration requires valid production origins, credentials and private transport", () => {
  const production = {
    NODE_ENV: "production",
    WEB_URL: origin,
    DATABASE_URL: "postgresql://test_role:fixture-only-credential@localhost/onedose_test",
    REGISTRATION_DATA_KEY: "a".repeat(64),
  };
  assert.equal(readApiConfig(production).origin.origin, origin);
  for (const [settings, expected] of [
    [{ WEB_URL: "http://onedose.example.test" }, /WEB_URL/],
    [{ WEB_URL: origin + "/path" }, /WEB_URL/],
    [{ DATABASE_URL: "bad credential value" }, /DATABASE_URL/],
    [{ DATABASE_URL: "postgresql://test_role:fixture-only-credential@database.example.test/onedose_test" }, /TLS/],
    [{ REGISTRATION_DATA_KEY: "" }, /REGISTRATION_DATA_KEY/],
    [{ MIGRATION_DATABASE_URL: "provisioning-only" }, /MIGRATION_DATABASE_URL/],
    [{ NODE_DEBUG: "http" }, /NODE_DEBUG/],
    [{ API_RATE_LIMIT_PER_MINUTE: "-1" }, /API_RATE_LIMIT_PER_MINUTE/],
  ]) {
    assert.throws(() => readApiConfig({ ...production, ...settings }), expected);
  }
});

test("the production API requires the configured HTTPS host and sends secure response headers", async () => {
  expectStatus(await suite.request("GET", "health"), 403);
  expectStatus(await request("GET", "health", { headers: { host: "wrong.example.test" } }), 403);
  const health = await request("GET", "health");
  expectStatus(health, 200);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("referrer-policy"), "no-referrer");
  assert.equal(health.headers.get("x-powered-by"), null);
  assert.equal(health.headers.get("strict-transport-security"), "max-age=31536000");
  assert.match(health.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(health.headers.get("cache-control"), "no-store");
  expectStatus(await request("GET", "/api/docs"), 404);
  expectStatus(await request("GET", "/api/docs-json"), 404);
});

test("production requires an exact origin and request marker and does not enable CORS", async () => {
  const body = { username: "security_admin", password };
  expectStatus(await request("POST", "auth/login", { body, requestOrigin: null }), 403);
  const cross = await request("POST", "auth/login", { body, requestOrigin: "https://other.example.test" });
  expectStatus(cross, 403);
  assert.equal(cross.headers.get("access-control-allow-origin"), null);
  const preflight = await request("OPTIONS", "auth/login", {
    requestOrigin: "https://other.example.test", headers: { "access-control-request-method": "POST" },
  });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  expectStatus(await request("POST", "auth/login", { body, marker: false }), 403);
  expectStatus(await request("GET", "identity/users"), 401);
});

test("staff authentication sets a host-only secure cookie and signs out cleanly", async () => {
  const signedIn = await request("POST", "auth/login", { body: { username: "security_admin", password } });
  expectStatus(signedIn, 200);
  cookie = authCookie(signedIn);
  assert.match(cookie, /^__Host-onedose_session=/);
  assert.match(signedIn.cookies[0], /; Secure(?:;|$)/);
  assert.match(signedIn.cookies[0], /; Path=\/;/);
  assert.doesNotMatch(signedIn.cookies[0], /; Domain=/i);
  expectStatus(await request("GET", "identity/users", { cookie }), 200);
  expectStatus(await request("GET", "identity/users?query=%00", { cookie }), 400);
  expectStatus(await request("GET", "auth/me", { cookie: `${cookie}; ${cookie}` }), 401);
  const signOut = await request("POST", "auth/logout", { cookie });
  expectStatus(signOut, 204);
  assert.match(signOut.cookies[0], /^__Host-onedose_session=;/);
  assert.match(signOut.cookies[0], /Max-Age=0/);
  expectStatus(await request("GET", "auth/me", { cookie }), 401);
});

test("the request boundary rejects unsupported formats, oversized bodies and malformed JSON", async () => {
  expectStatus(await request("POST", "auth/login", { rawBody: "fixture", headers: { "content-type": "multipart/form-data" } }), 415);
  expectStatus(await request("POST", "auth/login", { rawBody: "fixture", headers: { "content-type": "text/plain" } }), 415);
  const malformed = await request("POST", "auth/login", { rawBody: '{"private-fragment":', headers: { "content-type": "application/json" } });
  expectStatus(malformed, 400);
  assert.deepEqual(malformed.body, { statusCode: 400, message: "Invalid request body." });
  expectStatus(await request("POST", "auth/login", { body: { username: "x".repeat(197000) } }), 413);
});

test("the general API limit returns a retry interval and keeps independent client buckets", async () => {
  const limited = { headers: { "x-forwarded-for": "192.0.2.31" } };
  const results = await Promise.all(Array.from({ length: 37 }, () => request("GET", "health", limited)));
  const denied = results.find(({ status }) => status === 429);
  assert.ok(denied, "At least one request must be rate limited.");
  assert.match(denied.headers.get("retry-after"), /^\d+$/);
  expectStatus(await request("GET", "health", { headers: { "x-forwarded-for": "192.0.2.32" } }), 200);
});

test("production refuses an owner database account and the deployed grants protect audit tables", async () => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = process.env.ONEDOSE_SECURITY_TEST_DATABASE_URL;
  const owner = new Database();
  try {
    await assert.rejects(owner.assertProductionAccess(), /restricted runtime role/);
  } finally {
    await owner.onModuleDestroy();
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
  const { rows: [privileges] } = await database.query(`
    SELECT has_table_privilege(rolname, 'audit_log', 'INSERT') AS insert_audit,
      has_table_privilege(rolname, 'audit_log', 'DELETE,TRUNCATE') AS delete_audit,
      has_any_column_privilege(rolname, 'audit_log', 'UPDATE') AS update_audit,
      has_schema_privilege(rolname, 'public', 'CREATE') AS create_schema_objects
    FROM pg_roles WHERE rolname LIKE 'onedose_runtime_%'
      AND has_table_privilege(rolname, 'schema_migration', 'SELECT')
  `);
  assert.deepEqual(privileges, { insert_audit: true, delete_audit: false, update_audit: false, create_schema_objects: false });
});
