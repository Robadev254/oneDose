import { createHash } from "node:crypto";
import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { Database } from "../../common/database.js";

export const digestToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function enforceIdentityLimit(allowed: boolean): void {
  if (!allowed) throw new HttpException("Too many attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
}

@Injectable()
export class IdentityRate {
  private cleanupAt = 0;

  constructor(private readonly db: Database) {}

  async allow(scope: string, subject: string, limit: number, seconds: number): Promise<boolean> {
    const now = Date.now();
    if (now >= this.cleanupAt) {
      this.cleanupAt = now + 60_000;
      await this.db.query("DELETE FROM identity_rate_bucket WHERE expires_at<=now()");
    }
    const { rows: [bucket] } = await this.db.query<{ attempts: number }>(`
      INSERT INTO identity_rate_bucket (bucket_key,attempts,expires_at)
      VALUES ($1,1,now()+make_interval(secs=>$3))
      ON CONFLICT (bucket_key) DO UPDATE SET
        attempts=CASE WHEN identity_rate_bucket.expires_at<=now() THEN 1 ELSE LEAST(identity_rate_bucket.attempts+1,$2+1) END,
        expires_at=CASE WHEN identity_rate_bucket.expires_at<=now() THEN EXCLUDED.expires_at ELSE identity_rate_bucket.expires_at END
      RETURNING attempts
    `, [`${scope}:${digestToken(subject)}`, limit, seconds]);
    return Boolean(bucket && bucket.attempts <= limit);
  }
}
