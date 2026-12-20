import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";

const target = new URL("../../.env", import.meta.url);
const secret = () => randomBytes(32).toString("hex");

const postgresPassword = secret();
const values = {
  NODE_ENV: "development",
  API_PORT: 3000,
  API_RATE_LIMIT_PER_MINUTE: 600,
  WEB_PORT: 5173,
  WEB_URL: "http://localhost:5173",
  POSTGRES_USER: "onedose",
  POSTGRES_DB: "onedose",
  POSTGRES_PORT: 5432,
  POSTGRES_PASSWORD: postgresPassword,
  DATABASE_URL: `postgresql://onedose:${postgresPassword}@127.0.0.1:5432/onedose`,
  REDIS_PORT: 6379,
  REDIS_URL: "redis://127.0.0.1:6379",
  S3_PORT: 9000,
  S3_ENDPOINT: "http://127.0.0.1:9000",
  S3_ACCESS_KEY: "onedose-local",
  S3_SECRET_KEY: secret(),
  S3_BUCKET: "onedose-files",
  REGISTRATION_DATA_KEY: secret(),
  SMTP_URL: "",
  MAIL_FROM: "",
  HIE_BASE_URL: "",
  HIE_CLIENT_ID: "",
  HIE_CLIENT_SECRET: "",
  SHA_FACILITY_TOKEN: "",
  MPESA_CONSUMER_KEY: "",
  MPESA_CONSUMER_SECRET: "",
  MPESA_SHORTCODE: "",
  MPESA_PASSKEY: "",
  SMS_API_KEY: "",
};
const contents = Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join("");

try {
  await writeFile(target, contents, { flag: "wx", mode: 0o600 });
  console.log("Created .env with local credentials.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Using the existing .env.");
}
