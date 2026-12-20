import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(argon2);
const cost = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const saltLength = 16;
const encodedSaltLength = 22;
const encodedHashLength = 43;
const prefix = `$argon2id$v=19$m=${cost.memory},t=${cost.passes},p=${cost.parallelism}$`;
const encode = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

export function normalizeUsername(username: string): string | null {
  const normalized = username.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._@-]{2,63}$/.test(normalized) ? normalized : null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(saltLength);
  const hash = await derive("argon2id", { ...cost, message: password, nonce: salt });
  return `${prefix}${encode(salt)}$${encode(hash)}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  if (
    !encoded.startsWith(prefix) ||
    encoded.length !== prefix.length + encodedSaltLength + 1 + encodedHashLength
  ) return false;
  const [saltText, hashText] = encoded.slice(prefix.length).split("$");
  if (saltText?.length !== encodedSaltLength || hashText?.length !== encodedHashLength) return false;

  const salt = Buffer.from(saltText, "base64");
  const expected = Buffer.from(hashText, "base64");
  if (encode(salt) !== saltText || encode(expected) !== hashText) return false;

  const actual = await derive("argon2id", { ...cost, message: password, nonce: salt });
  return timingSafeEqual(actual, expected);
}
