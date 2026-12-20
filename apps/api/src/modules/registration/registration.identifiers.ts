import { createCipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";

type IdentifierKind = "national-id" | "birth-certificate";

function registrationKey(purpose: string): Buffer {
  const key = process.env.REGISTRATION_DATA_KEY;
  if (!key || !/^[0-9a-f]{64}$/i.test(key)) {
    throw new ServiceUnavailableException("Private identifier storage is unavailable.");
  }
  return Buffer.from(hkdfSync("sha256", Buffer.from(key, "hex"), "", `onedose-registration-v1:${purpose}`, 32));
}

export function identifierFingerprint(facilityId: string, kind: IdentifierKind, value: string): Buffer {
  const canonical = value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return createHmac("sha256", registrationKey("fingerprint"))
    .update(`${facilityId}:${kind}:${canonical}`)
    .digest();
}

export function encryptIdentifier(facilityId: string, kind: IdentifierKind, value: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", registrationKey("encryption"), iv);
  cipher.setAAD(Buffer.from(`${facilityId}:${kind}`));
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.of(1), iv, cipher.getAuthTag(), encrypted]);
}
