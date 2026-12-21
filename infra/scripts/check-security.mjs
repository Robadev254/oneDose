import { execFileSync, spawn } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = fileURLToPath(new URL("../../", import.meta.url));
const requireGit = process.argv.includes("--require-git");
const ci = process.argv.includes("--ci");
const failures = [];
const privateValues = new Set();
const credentialPatterns = [
  /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  /\b(?:sk-proj-|sk-svcacct-|xox[baprs]-)[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[A-Za-z0-9_-]{35}\b/,
  /\b(?:sk_live_|rk_live_)[A-Za-z0-9]{16,}\b/,
  // Ignore the single documented example, including when scanning past revisions.
  /\bsmtps?:\/\/(?!<encoded-user>:<encoded-password>@<regional-smtp-endpoint>:587\b)[^\s/:@"']+:[^\s/@"']+@[^\s/"']+/i,
];

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function loopback(hostname) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

function readUrl(name, value, protocols) {
  try {
    const parsed = new URL(value);
    if (protocols.includes(parsed.protocol) && parsed.hostname) return parsed;
  } catch { /* Report field names only. */ }
  failures.push(`${name} is missing or uses an invalid URL.`);
  return undefined;
}

async function checkLocalEnvironment() {
  const pathname = join(root, ".env");
  const info = await lstat(pathname).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) {
    failures.push(".env is missing. Run pnpm setup:env for local development.");
    return;
  }
  if (!info.isFile()) {
    failures.push(".env must be a regular file.");
    return;
  }
  if ((info.mode & 0o077) !== 0) failures.push(".env permits group or public access. Set its mode to 600.");
  const values = parseEnv(await readFile(pathname, "utf8"));
  for (const [name, value] of Object.entries(values)) {
    if (/^(?:VITE_|ONEDOSE_PUBLIC_)/.test(name) && /(?:KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL|DATABASE|SMTP)/i.test(name)) {
      failures.push(`${name} uses a frontend naming prefix for a sensitive variable.`);
    }
    if (value.length >= 16 && /(?:PASSWORD|SECRET|TOKEN|PASSKEY|_KEY$)/.test(name)) privateValues.add(value);
  }
  for (const name of ["POSTGRES_PASSWORD", "S3_SECRET_KEY"]) {
    if (!values[name] || values[name].length < 16 || /replace_on_setup|changeme/i.test(values[name])) {
      failures.push(`${name} requires a non-placeholder secret of at least 16 characters.`);
    }
  }
  if (!/^[a-f0-9]{64}$/i.test(values.REGISTRATION_DATA_KEY ?? "")) failures.push("REGISTRATION_DATA_KEY must contain 64 hexadecimal characters.");
  if (!["development", "test", "production"].includes(values.NODE_ENV)) failures.push("NODE_ENV must be development, test or production.");
  const database = readUrl("DATABASE_URL", values.DATABASE_URL, ["postgres:", "postgresql:"]);
  if (values.SMTP_URL || values.MAIL_FROM) {
    const smtp = readUrl("SMTP_URL", values.SMTP_URL, ["smtp:", "smtps:"]);
    if (smtp?.password) privateValues.add(values.SMTP_URL);
    if (!values.MAIL_FROM) failures.push("MAIL_FROM is required when SMTP_URL is set.");
  }
  const web = readUrl("WEB_URL", values.WEB_URL, ["http:", "https:"]);
  if (web && (web.pathname !== "/" || web.username || web.password || web.search || web.hash)) failures.push("WEB_URL must be an origin.");
  if (values.NODE_ENV === "production") {
    if (web?.protocol !== "https:") failures.push("Production WEB_URL requires HTTPS.");
    if (database && !loopback(database.hostname) && database.searchParams.get("sslmode") !== "verify-full") {
      failures.push("Remote production DATABASE_URL requires verified TLS.");
    }
    if (values.MIGRATION_DATABASE_URL) failures.push("Keep MIGRATION_DATABASE_URL out of the production API environment file.");
  } else {
    const redis = readUrl("REDIS_URL", values.REDIS_URL, ["redis:", "rediss:"]);
    const storage = readUrl("S3_ENDPOINT", values.S3_ENDPOINT, ["http:", "https:"]);
    if (database && loopback(database.hostname) &&
        ((database.port || "5432") !== (values.POSTGRES_PORT || "5432")
        || decodeUrlField(database.username) !== (values.POSTGRES_USER || "onedose")
        || decodeUrlField(database.pathname) !== "/" + (values.POSTGRES_DB || "onedose")
        || decodeUrlField(database.password) !== values.POSTGRES_PASSWORD)) {
      failures.push("DATABASE_URL and local Compose PostgreSQL settings do not match.");
    }
    if (web && loopback(web.hostname) && (web.port || (web.protocol === "https:" ? "443" : "80")) !== (values.WEB_PORT || "5173")) {
      failures.push("WEB_URL and WEB_PORT do not match.");
    }
    if (redis && loopback(redis.hostname) && (redis.port || "6379") !== (values.REDIS_PORT || "6379")) failures.push("REDIS_URL and REDIS_PORT do not match.");
    if (storage && loopback(storage.hostname) && (storage.port || "80") !== (values.S3_PORT || "9000")) failures.push("S3_ENDPOINT and S3_PORT do not match.");
  }
  for (const name of ["API_PORT", "WEB_PORT", "POSTGRES_PORT", "REDIS_PORT", "S3_PORT"]) {
    if (values[name] && (!/^\d+$/.test(values[name]) || Number(values[name]) < 1 || Number(values[name]) > 65535)) {
      failures.push(`${name} must be a valid TCP port.`);
    }
  }
  if (values.API_RATE_LIMIT_PER_MINUTE && (!/^\d+$/.test(values.API_RATE_LIMIT_PER_MINUTE)
    || Number(values.API_RATE_LIMIT_PER_MINUTE) < 1 || Number(values.API_RATE_LIMIT_PER_MINUTE) > 100000)) {
    failures.push("API_RATE_LIMIT_PER_MINUTE is outside the allowed range.");
  }
  console.log("Checked local environment names, permissions and configuration consistency.");
}

function decodeUrlField(value) {
  try { return decodeURIComponent(value); }
  catch { return undefined; }
}

function secretEnvPath(file) {
  const name = file.split("/").at(-1);
  return /\.env(?:[.~]|$)|^\.envrc(?:[.~]|$)/.test(name);
}

function containsCredential(source) {
  return credentialPatterns.some((pattern) => pattern.test(source)) || [...privateValues].some((value) => source.includes(value));
}

const excluded = new Set([".git", ".agents", ".codex", ".aws", ".ssh", ".secrets", "secrets", "node_modules", "dist", "coverage"]);
async function textPaths(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    if (excluded.has(entry.name) || secretEnvPath(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...await textPaths(path));
    else if (entry.isFile()) paths.push(relative(root, path));
  }
  return paths;
}

async function scanFiles(paths) {
  let checked = 0;
  let matches = 0;
  for (const path of paths) {
    const absolute = join(root, path);
    const info = await lstat(absolute).catch(() => null);
    if (!info?.isFile() || info.size > 8 * 1024 * 1024) continue;
    const contents = await readFile(absolute);
    if (contents.includes(0)) continue;
    checked++;
    if (containsCredential(contents.toString("utf8"))) matches++;
  }
  if (matches) failures.push(`Credential signatures or current secret values matched in ${matches} text files. Review them with a redacting secret scanner.`);
  console.log(`Scanned ${checked} text files. Credential values are suppressed.`);
}

async function scanGitHistory() {
  const sensitivePaths = [
    ":(glob)**/*.env", ":(glob)**/*.env.*", ":(glob)**/*.env~", ":(glob)**/.envrc", ":(glob)**/.envrc.*", ":(glob)**/.envrc~",
    // The removed example contained placeholders. The signature scan still checks its history.
    ":(exclude,glob)**/.env.example",
  ];
  if (git(["log", "--all", "--format=%H", "-1", "--", ...sensitivePaths]).trim()) {
    failures.push("A private environment file appears in Git history.");
  }
  const log = spawn("git", ["log", "--all", "-p", "-m", "--no-ext-diff", "--no-textconv", "--format=", "-U0"],
    { cwd: root, stdio: ["ignore", "pipe", "ignore"] });
  const result = new Promise((resolve, reject) => {
    log.once("error", reject);
    log.once("close", resolve);
  });
  let matches = 0;
  for await (const line of createInterface({ input: log.stdout })) {
    if (line.startsWith("+") && !line.startsWith("+++") && containsCredential(line)) matches++;
  }
  if (await result !== 0) failures.push("Git history scanning did not complete.");
  else if (matches) failures.push(`Git history contains ${matches} added lines matching credential signatures or local secret values.`);
  else console.log("Git history scanned for private environment files and credential signatures.");
}

if (!ci) await checkLocalEnvironment();

let hasGit = false;
try {
  hasGit = git(["rev-parse", "--is-inside-work-tree"]).trim() === "true";
} catch { /* The workspace can be distributed without Git metadata. */ }
if (hasGit) {
  const tracked = git(["ls-files", "-z"]).split("\0").filter(Boolean);
  const trackedIgnored = git(["ls-files", "--cached", "--ignored", "--exclude-from=.gitignore", "-z"]);
  if (trackedIgnored || tracked.some(secretEnvPath)) failures.push("Git tracks files excluded by the repository ignore rules.");
  for (const file of [".env", ".env.example", "apps/api/.env.local", "infra/private.pem", ".aws/credentials"]) {
    try { git(["check-ignore", "-q", "--no-index", "--", file]); }
    catch { failures.push(`${file} is not ignored by Git.`); }
  }
  await scanFiles(tracked.filter((file) => !secretEnvPath(file)));
  await scanGitHistory();
} else {
  await scanFiles(await textPaths(root));
  const message = "Git history and tracked files could not be verified in this workspace.";
  if (requireGit) failures.push(message);
  else console.log(message);
}
await scanFiles(await textPaths(join(root, "apps/web/dist")).catch((error) => {
  if (error.code === "ENOENT") return [];
  throw error;
}));
for (const issue of failures) console.error(issue);
if (failures.length) process.exitCode = 1;
