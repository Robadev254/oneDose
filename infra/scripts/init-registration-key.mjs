import { randomBytes } from "node:crypto";
import { appendFile, chmod, open, readFile, unlink } from "node:fs/promises";
import { parseEnv } from "node:util";

const target = new URL("../../.env", import.meta.url);
const lockPath = new URL("../../.env.registration-key.lock", import.meta.url);
const lock = await open(lockPath, "wx", 0o600);

try {
  const contents = await readFile(target, "utf8");
  const existing = parseEnv(contents).REGISTRATION_DATA_KEY;
  if (existing && !/^[a-f0-9]{64}$/i.test(existing)) {
    throw new Error("REGISTRATION_DATA_KEY must contain exactly 64 hexadecimal characters.");
  }
  await chmod(target, 0o600);
  if (existing) {
    console.log("Using the existing registration key.");
  } else {
    await appendFile(target, `\nREGISTRATION_DATA_KEY=${randomBytes(32).toString("hex")}\n`);
    console.log("Created the registration key in .env.");
  }
} finally {
  await lock.close();
  await unlink(lockPath);
}
