import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as requestHttp } from "node:http";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";

const runFile = promisify(execFile);
const apiDirectory = fileURLToPath(new URL("../", import.meta.url));
const origin = "http://localhost:5173";
const allowedSuites = new Set(["identity", "registration", "scheduling", "ehr", "pharmacy", "billing", "diagnostics", "inpatient", "inventory", "tech", "security"]);

function dedicatedDatabase(suite) {
  const variable = `ONEDOSE_${suite.toUpperCase()}_TEST_DATABASE_URL`;
  const expectedName = `onedose_${suite}_test`;
  const connectionString = process.env[variable];
  assert(connectionString, `Use the disposable runner or set ${variable} to an empty local test database.`);
  const url = new URL(connectionString);
  assert(["postgres:", "postgresql:"].includes(url.protocol), "A PostgreSQL test database URL is required.");
  assert(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "The test database must be local.");
  assert(new RegExp(`^/${expectedName}(?:_[a-z0-9]+)?$`).test(url.pathname), `Use a dedicated ${expectedName} database.`);
  assert(!url.search && !url.hash, "Test database connection overrides are not supported.");
  return connectionString;
}

async function vacantPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function proxyFixtureRequest(url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const request = requestHttp(url, { method, headers, signal }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        const fields = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          fields.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
        }
        resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: response.statusCode, headers: fields }));
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

export function expectStatus(response, expected) {
  assert.equal(response.status, expected, JSON.stringify(response.body));
  return response.body;
}

export function authCookie(response) {
  assert.equal(response.cookies.length, 1);
  const [setCookie] = response.cookies;
  assert.match(setCookie, /;\s*HttpOnly\b/i);
  assert.match(setCookie, /;\s*SameSite=(Strict|Lax)\b/i);
  assert.match(setCookie, /;\s*Path=\//i);
  return setCookie.split(";")[0];
}

export function createHttpTestHarness(suite) {
  assert(allowedSuites.has(suite), "Unknown HTTP integration suite.");
  let client;
  let api;
  let apiExit;
  let baseUrl;
  let environment;
  let runtimeRole;

  function databaseCommand(command, overrides = {}) {
    return runFile(process.execPath, ["scripts/database.mjs", command], {
      cwd: apiDirectory,
      env: { ...environment, ...overrides, MIGRATION_DATABASE_URL: "", DATABASE_URL: environment.DATABASE_URL, NODE_ENV: "test" },
      timeout: 60000,
    });
  }

  async function request(method, path, { body, rawBody, cookie, marker = true, requestOrigin = origin, headers: extraHeaders = {} } = {}) {
    const headers = { accept: "application/json", ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    if (method !== "GET") {
      if (marker) headers["x-onedose-request"] = "1";
      if (requestOrigin) headers.origin = requestOrigin;
    }
    if (body !== undefined) headers["content-type"] = "application/json";
    const send = headers.host ? proxyFixtureRequest : fetch;
    const response = await send(new URL(path.startsWith("/") ? path : `/api/v1/${path}`, baseUrl), {
      method,
      headers,
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(10000),
    });
    const content = await response.text();
    return {
      status: response.status,
      body: content && response.headers.get("content-type")?.includes("application/json") ? JSON.parse(content) : content,
      cookies: response.headers.getSetCookie(),
      cacheControl: response.headers.get("cache-control"),
      headers: response.headers,
    };
  }

  async function start({ overrides = {}, fixtures = async () => {}, apiOverrides = {}, readyHeaders, restrictedRuntime = false } = {}) {
    const url = dedicatedDatabase(suite);
    assert.match(process.version, /^v24\./, "The HTTP integration tests require Node.js 24.");
    client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
    await client.connect();
    const { rows: [existing] } = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND c.relkind IN ('r', 'p', 'm', 'f', 'v')
      ) AS present
    `);
    assert(!existing.present, "The test database must be empty before the suite starts.");
    const port = await vacantPort();
    baseUrl = `http://127.0.0.1:${port}`;
    environment = { ...process.env, ...overrides, NODE_ENV: "test", DATABASE_URL: url, API_PORT: String(port), WEB_URL: origin };
    await databaseCommand("migrate");
    await databaseCommand("seed");
    await fixtures(client);

    let runtimeUrl = url;
    if (restrictedRuntime || process.env.ONEDOSE_TEST_RESTRICTED_RUNTIME === "1") {
      const name = `onedose_runtime_${randomBytes(8).toString("hex")}`;
      const password = randomBytes(32).toString("hex");
      await client.query(`CREATE ROLE "${name}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
      runtimeRole = name;
      const grants = await readFile(new URL("../../../infra/postgres/runtime-grants.sql", import.meta.url), "utf8");
      await client.query(grants.replace(/^\\set .*\n/, "").replaceAll(':"runtime_role"', `"${name}"`));
      const runtime = new URL(url);
      runtime.username = name;
      runtime.password = password;
      runtimeUrl = runtime.href;
    }

    api = spawn(process.execPath, ["dist/main.js"], {
      cwd: apiDirectory,
      env: { ...environment, ...apiOverrides, MIGRATION_DATABASE_URL: "", DATABASE_URL: runtimeUrl },
      stdio: ["ignore", "pipe", "pipe"],
    });
    apiExit = new Promise((resolve) => {
      api.once("exit", resolve);
      api.once("error", resolve);
    });
    let output = "";
    api.stdout.on("data", (chunk) => { output = (output + chunk).slice(-12000); });
    api.stderr.on("data", (chunk) => { output = (output + chunk).slice(-12000); });
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline && api.exitCode === null && api.signalCode === null) {
      let response;
      try { response = await request("GET", "ready", { headers: readyHeaders }); } catch { /* API port may not be listening yet. */ }
      if (response?.status === 200) return client;
      await sleep(100);
    }
    assert.fail(`The compiled API did not become ready on ${baseUrl}.\n${output}`);
  }

  async function stop() {
    if (api && api.exitCode === null) {
      api.kill("SIGTERM");
      const stopped = await Promise.race([apiExit.then(() => true), sleep(4000, false, { ref: false })]);
      if (!stopped) {
        api.kill("SIGKILL");
        await apiExit;
      }
    }
    if (runtimeRole && client) await client.query(`DROP OWNED BY "${runtimeRole}"; DROP ROLE "${runtimeRole}"`);
    await client?.end();
  }

  return { databaseCommand, request, start, stop };
}
