import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import pg from "pg";

const command = process.argv[2];
const seedWorkflows = command === "seed-workflows";
const seed = command === "seed" || seedWorkflows;
if (!["migrate", "seed", "seed-workflows", "admin", "admin-email"].includes(command)) {
  throw new Error("Use db:migrate, db:seed, db:seed:workflows, db:admin, or db:admin-email.");
}

try {
  loadEnvFile(new URL("../../../.env", import.meta.url));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const databaseUrl = seed ? process.env.DATABASE_URL
  : process.env.MIGRATION_DATABASE_URL || (process.env.NODE_ENV === "production" ? undefined : process.env.DATABASE_URL);
if (!databaseUrl) throw new Error("Set DATABASE_URL for development or MIGRATION_DATABASE_URL for production maintenance.");
let database;
try {
  database = new URL(databaseUrl);
} catch {
  throw new Error("The database connection URL is invalid.");
}
if (!["postgres:", "postgresql:"].includes(database.protocol)) {
  throw new Error("DATABASE_URL must be a PostgreSQL connection URL.");
}
const localDatabase = ["127.0.0.1", "localhost", "[::1]"].includes(database.hostname);
if (process.env.NODE_ENV === "production"
    && ((!localDatabase && !database.searchParams.has("sslmode"))
      || database.searchParams.getAll("sslmode").some((mode) => mode !== "verify-full"))) {
  throw new Error("Use verified TLS for production database maintenance outside loopback.");
}
if (seed && (
  !["development", "test"].includes(process.env.NODE_ENV) ||
  !localDatabase
)) {
  throw new Error("The synthetic seed requires a local development or test database.");
}

const bootstrap = ["admin", "admin-email"].includes(command) ? await import("./bootstrap-admin.mjs") : null;
const admin = command === "admin" ? await bootstrap.getAdminCredentials() : null;
const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
const migrations = new URL("../migrations/", import.meta.url);

async function transaction(operation) {
  await client.query("BEGIN");
  try {
    await operation();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function readMigrations() {
  const files = (await readdir(migrations)).filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name)).sort();
  if (files.length === 0) throw new Error("No SQL migrations were found.");
  return Promise.all(files.map(async (name) => {
    const sql = await readFile(new URL(name, migrations), "utf8");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  }));
}

try {
  await client.connect();
  await client.query("SELECT pg_advisory_lock(487396, 1)");
  if (command === "migrate") {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migration (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
  }

  const files = await readMigrations();
  const installed = await client.query("SELECT name, checksum FROM schema_migration ORDER BY name");
  for (const [index, applied] of installed.rows.entries()) {
    if (files[index]?.name !== applied.name || files[index].checksum !== applied.checksum) {
      throw new Error(`Migration history differs at ${applied.name}. Add a new migration to change the schema.`);
    }
  }

  const remaining = files.slice(installed.rowCount);
  if (seed) {
    if (remaining.length) throw new Error("Run pnpm db:migrate before seeding.");
    const sql = await readFile(new URL("../seeds/development.sql", import.meta.url), "utf8");
    const workflows = seedWorkflows ? await Promise.all(
      ["workflows.sql", "demo-workspaces.sql"].map((name) => readFile(new URL(`../seeds/${name}`, import.meta.url), "utf8")),
    ) : [];
    await transaction(async () => {
      await client.query(sql);
      for (const scenario of workflows) await client.query(scenario);
    });
    console.log(seedWorkflows ? "Synthetic department scenarios are ready in the DEMO facility." : "Synthetic development data is ready.");
  } else if (bootstrap && admin) {
    if (remaining.length) throw new Error("Run pnpm db:migrate before creating an administrator.");
    await transaction(() => bootstrap.createAdmin(client, admin));
    console.log(`Administrator ${admin.username} created for ${admin.facilityCode}.`);
  } else if (command === "admin-email" && bootstrap) {
    if (remaining.length) throw new Error("Run pnpm db:migrate before setting an administrator recovery email.");
    const identity = bootstrap.getAdminIdentity();
    const email = bootstrap.getAdminRecoveryEmail(true);
    try {
      await transaction(() => bootstrap.setAdminRecoveryEmail(client, { ...identity, email }));
    } catch (error) {
      if (error.constraint === "app_user_recovery_email_unique") throw new Error("This recovery email cannot be used.");
      throw error;
    }
    console.log(`Administrator recovery email updated for ${identity.username} in ${identity.facilityCode}.`);
  } else {
    for (const { name, sql, checksum } of remaining) {
      await transaction(async () => {
        await client.query(sql);
        await client.query("INSERT INTO schema_migration (name, checksum) VALUES ($1, $2)", [name, checksum]);
      });
      console.log(`Applied ${name}`);
    }
    if (remaining.length === 0) console.log("Database migrations are current.");
  }
} finally {
  await client.end();
}
