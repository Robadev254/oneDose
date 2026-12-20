import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { Database } from "../../common/database.js";
import type { SessionUser } from "../identity/identity.types.js";
import { encryptIdentifier, identifierFingerprint } from "./registration.identifiers.js";
import type { IdentityCandidate, PatientDetail, PatientMatch, PatientSummary, ProfileInput } from "./registration.types.js";

const summaryFields = `
  p.patient_id AS id, p.mrn, p.first_name AS "firstName", p.last_name AS "lastName",
  to_char(p.dob, 'YYYY-MM-DD') AS dob, p.sex, p.identity_status AS "identityStatus", p.status
`;
const processingPurpose = "data_processing";
const pageSize = 25;

type StoredValue = string | boolean | Buffer | null | undefined;
type CandidateFingerprints = { nationalId: Buffer | null; birthCertificate: Buffer | null };

const fingerprints = (facilityId: string, candidate: IdentityCandidate): CandidateFingerprints => ({
  nationalId: candidate.nationalId ? identifierFingerprint(facilityId, "national-id", candidate.nationalId) : null,
  birthCertificate: candidate.birthCertificate
    ? identifierFingerprint(facilityId, "birth-certificate", candidate.birthCertificate)
    : null,
});

const identifiersDisagree = (source: Buffer | null, target: Buffer | null) =>
  source !== null && target !== null && !source.equals(target);

function profileColumns(facilityId: string, input: ProfileInput, hashes: CandidateFingerprints) {
  const columns: Record<string, StoredValue> = {
    first_name: input.firstName,
    last_name: input.lastName,
    dob: input.dob,
    sex: input.sex,
    identity_status: input.identityStatus,
    phone: input.phone,
    address: input.address,
    county: input.county,
    sha_member_no: input.shaMemberNo,
    payer_id: input.payerId,
    national_id_ciphertext: input.nationalId ? encryptIdentifier(facilityId, "national-id", input.nationalId) : input.nationalId,
    national_id_fingerprint: input.nationalId === undefined ? undefined : hashes.nationalId,
    birth_cert_ciphertext: input.birthCertificate
      ? encryptIdentifier(facilityId, "birth-certificate", input.birthCertificate)
      : input.birthCertificate,
    birth_cert_fingerprint: input.birthCertificate === undefined ? undefined : hashes.birthCertificate,
    consent_data_processing: input.consent === undefined ? undefined : input.consent.status === "granted",
  };
  // The SQL column names come from this mapping. Form values are always bound as parameters.
  return Object.entries(columns).filter(([, value]) => value !== undefined);
}

function checkDuplicates(matches: PatientMatch[], duplicateAcknowledged: boolean): void {
  const exact = matches.some((match) => match.strength === "exact");
  if (exact || (matches.length > 0 && !duplicateAcknowledged)) {
    throw new ConflictException({
      statusCode: 409,
      code: exact ? "exact_duplicate" : "possible_duplicate",
      message: exact
        ? "This identifier is already linked to a patient record. Review the matching record."
        : "Possible patient matches were found. Review them before saving.",
      matches,
    });
  }
}

@Injectable()
export class RegistrationService {
  constructor(private readonly db: Database) {}

  async directory(actor: SessionUser, query: string, offset: number) {
    return this.db.transaction(async (tx) => {
      const where = `WHERE p.facility_id = $1 AND p.deleted_at IS NULL AND (
        strpos(lower(p.mrn), lower($2)) > 0
        OR strpos(lower(concat_ws(' ', p.first_name, p.last_name)), lower($2)) > 0
        OR strpos(lower(concat_ws(' ', p.last_name, p.first_name)), lower($2)) > 0
      )`;
      const { rows: patients } = await tx.query<PatientSummary>(`
        SELECT ${summaryFields} FROM patient p ${where}
        ORDER BY lower(p.last_name), lower(p.first_name), p.mrn LIMIT ${pageSize} OFFSET $3
      `, [actor.facility.id, query, offset]);
      const { rows: [count] } = await tx.query<{total: string}>(`
        SELECT count(*) AS total FROM patient p ${where}
      `, [actor.facility.id, query]);
      await this.audit(tx, actor, "patient.directory_viewed", null);
      return { patients, total: Number(count?.total ?? 0) };
    });
  }

  async duplicates(actor: SessionUser, candidate: IdentityCandidate, excludeId: string | null) {
    const hashes = fingerprints(actor.facility.id, candidate);
    return this.db.transaction(async (tx) => {
      const matches = await this.findMatches(tx, actor.facility.id, candidate, hashes, excludeId);
      await this.audit(tx, actor, "patient.duplicate_checked", null);
      return { matches };
    });
  }

  async detail(actor: SessionUser, id: string): Promise<PatientDetail> {
    return this.db.transaction(async (tx) => {
      const patient = await this.findDetail(tx, actor.facility.id, id);
      await this.audit(tx, actor, "patient.viewed", patient.id);
      return patient;
    });
  }

  async payers(actor: SessionUser) {
    const { rows } = await this.db.query<{id: string; name: string; type: string}>(
      "SELECT payer_id AS id, name, type FROM payer WHERE facility_id = $1 ORDER BY name, payer_id",
      [actor.facility.id],
    );
    return rows;
  }

  async register(actor: SessionUser, input: ProfileInput): Promise<PatientDetail> {
    const facilityId = actor.facility.id;
    const hashes = fingerprints(facilityId, input);
    return this.db.transaction(async (tx) => {
      await this.lockRegistration(tx, facilityId);
      const matches = await this.findMatches(tx, facilityId, input, hashes, null);
      checkDuplicates(matches, input.duplicateAcknowledged);
      await this.checkPayer(tx, facilityId, input.payerId);
      const fields = profileColumns(facilityId, input, hashes);
      const columns = fields.map(([column]) => column).join(", ");
      const placeholders = fields.map((_, index) => `$${index + 2}`).join(", ");
      const { rows: [patient] } = await tx.query<{id: string}>(`
        INSERT INTO patient (facility_id, mrn, ${columns})
        VALUES ($1, 'MRN-' || nextval('patient_mrn_seq')::text, ${placeholders}) RETURNING patient_id AS id
      `, [facilityId, ...fields.map(([, value]) => value)]);
      if (!patient) throw new Error("Patient insert returned no patient.");
      await this.writeLinkedProfile(tx, actor, patient.id, input);
      await this.audit(tx, actor, "patient.registered", patient.id, {
        ...(matches.length ? { duplicateAcknowledged: true } : {}),
      });
      return this.findDetail(tx, facilityId, patient.id);
    });
  }

  async update(actor: SessionUser, id: string, version: number, input: ProfileInput): Promise<PatientDetail> {
    const facilityId = actor.facility.id;
    const hashes = fingerprints(facilityId, input);
    return this.db.transaction(async (tx) => {
      await this.lockRegistration(tx, facilityId);
      const current = await this.lockPatient(tx, facilityId, id);
      if (current.status !== "active") throw new ConflictException("Choose an active patient record to make changes.");
      this.checkVersion(current.version, version);
      const matches = await this.findMatches(tx, facilityId, input, hashes, id);
      checkDuplicates(matches, input.duplicateAcknowledged);
      await this.checkPayer(tx, facilityId, input.payerId);
      const fields = profileColumns(facilityId, input, hashes);
      const assignments = fields.map(([column], index) => `${column} = $${index + 3}`).join(", ");
      await tx.query(`
        UPDATE patient SET ${assignments}, version = version + 1, updated_at = now()
        WHERE facility_id = $1 AND patient_id = $2
      `, [facilityId, id, ...fields.map(([, value]) => value)]);
      await this.writeLinkedProfile(tx, actor, id, input);
      await this.audit(tx, actor, "patient.updated", id, {
        ...(matches.length ? { duplicateAcknowledged: true } : {}),
      });
      return this.findDetail(tx, facilityId, id);
    });
  }

  async merge(actor: SessionUser, source: string, target: string, version: number, reason: string): Promise<PatientDetail> {
    if (source === target) throw new BadRequestException("Choose a different patient record to keep.");
    const facilityId = actor.facility.id;
    return this.db.transaction(async (tx) => {
      await this.lockRegistration(tx, facilityId);
      const original = await this.lockPatient(tx, facilityId, source);
      const kept = await this.lockPatient(tx, facilityId, target);
      this.checkVersion(original.version, version);
      if (original.status !== "active" || kept.status !== "active" || kept.identityStatus !== "verified") {
        throw new ConflictException("Link an active duplicate to an active patient with a verified identity.");
      }
      if (identifiersDisagree(original.nationalIdFingerprint, kept.nationalIdFingerprint) ||
        identifiersDisagree(original.birthCertificateFingerprint, kept.birthCertificateFingerprint)) {
        throw new ConflictException("The patient records have different identity documents. Review the records before linking them.");
      }
      const { rows: [links] } = await tx.query<{has_links: boolean}>(`
        SELECT (
          EXISTS (SELECT 1 FROM appointment WHERE facility_id = $1 AND patient_id = $2)
          OR EXISTS (SELECT 1 FROM visit WHERE facility_id = $1 AND patient_id = $2)
          OR EXISTS (SELECT 1 FROM allergy WHERE facility_id = $1 AND patient_id = $2)
          OR EXISTS (SELECT 1 FROM patient WHERE facility_id = $1 AND merged_into = $2)
        ) AS has_links
      `, [facilityId, source]);
      if (links?.has_links || original.registryLinked) {
        throw new ConflictException("This record has linked activity and requires supervised reconciliation.");
      }
      await tx.query(`
        UPDATE patient SET status = 'merged', merged_into = $3, merge_reason = $4,
          version = version + 1, updated_at = now()
        WHERE facility_id = $1 AND patient_id = $2
      `, [facilityId, source, target, reason]);
      await this.audit(tx, actor, "patient.merged", source, { targetId: target });
      return this.findDetail(tx, facilityId, source);
    });
  }

  private async lockRegistration(tx: PoolClient, facilityId: string): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`onedose:registration:${facilityId}`]);
  }

  private async lockPatient(tx: PoolClient, facilityId: string, id: string) {
    const { rows: [patient] } = await tx.query<{
      status: PatientSummary["status"];
      identityStatus: PatientSummary["identityStatus"];
      version: number;
      registryLinked: boolean;
      nationalIdFingerprint: Buffer | null;
      birthCertificateFingerprint: Buffer | null;
    }>(`
      SELECT status, identity_status AS "identityStatus", version,
        client_registry_id IS NOT NULL AS "registryLinked",
        national_id_fingerprint AS "nationalIdFingerprint", birth_cert_fingerprint AS "birthCertificateFingerprint"
      FROM patient WHERE facility_id = $1 AND patient_id = $2 AND deleted_at IS NULL FOR UPDATE
    `, [facilityId, id]);
    if (!patient) throw new NotFoundException("Patient record not found.");
    return patient;
  }

  private checkVersion(current: number, expected: number): void {
    if (current !== expected) throw new ConflictException("The patient record changed. Reload it and try again.");
  }

  private async checkPayer(tx: PoolClient, facilityId: string, payerId?: string | null): Promise<void> {
    if (!payerId) return;
    const payer = await tx.query("SELECT 1 FROM payer WHERE facility_id = $1 AND payer_id = $2 FOR KEY SHARE", [facilityId, payerId]);
    if (payer.rowCount !== 1) throw new BadRequestException("Select a payer available at this facility.");
  }

  private async findMatches(
    tx: PoolClient, facilityId: string, candidate: IdentityCandidate, hashes: CandidateFingerprints, excludeId: string | null,
  ): Promise<PatientMatch[]> {
    const { rows } = await tx.query<PatientSummary & { strength: PatientMatch["strength"] }>(`
      WITH candidates AS (
        SELECT p.*,
          coalesce(p.national_id_fingerprint = $5, false)
            OR coalesce(p.birth_cert_fingerprint = $6, false) AS exact,
          lower(p.first_name) = lower($2) AND lower(p.last_name) = lower($3) AS same_name
        FROM patient p WHERE p.facility_id = $1 AND ($7::uuid IS NULL OR p.patient_id <> $7)
      )
      SELECT ${summaryFields}, CASE WHEN p.exact THEN 'exact' ELSE 'possible' END AS strength
      FROM candidates p
      WHERE p.exact OR (
        p.status = 'active' AND p.deleted_at IS NULL AND (
          (p.same_name AND (p.dob = $4::date OR p.dob IS NULL OR $4::date IS NULL))
          OR (p.dob = $4::date AND similarity(
            lower(concat_ws(' ', p.first_name, p.last_name)), lower(concat_ws(' ', $2::text, $3::text))
          ) >= 0.72)
        )
      )
      ORDER BY p.exact DESC, p.same_name DESC, p.created_at, p.patient_id LIMIT 10
    `, [facilityId, candidate.firstName, candidate.lastName, candidate.dob, hashes.nationalId, hashes.birthCertificate, excludeId]);
    return rows.map(({ strength, ...patient }) => ({ patient, strength }));
  }

  private async findDetail(tx: PoolClient, facilityId: string, id: string): Promise<PatientDetail> {
    const { rows: [patient] } = await tx.query<PatientDetail>(`
      SELECT ${summaryFields}, p.phone, p.address, p.county,
        p.national_id_ciphertext IS NOT NULL AS "hasNationalId",
        p.birth_cert_ciphertext IS NOT NULL AS "hasBirthCertificate",
        p.sha_member_no AS "shaMemberNo", p.payer_id AS "payerId", p.merged_into AS "mergedInto", p.version,
        (
          SELECT jsonb_build_object('name', k.name, 'relationship', k.relationship, 'phone', k.phone)
          FROM next_of_kin k WHERE k.facility_id = p.facility_id
            AND k.patient_id = p.patient_id AND k.superseded_at IS NULL
          ORDER BY k.created_at DESC, k.kin_id DESC LIMIT 1
        ) AS "nextOfKin",
        coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'status', c.status, 'policyVersion', c.policy_version, 'recordedAt', c.recorded_at
          ) ORDER BY c.recorded_at DESC, c.consent_id DESC)
          FROM consent c WHERE c.facility_id = p.facility_id AND c.patient_id = p.patient_id AND c.purpose = $3
        ), '[]'::jsonb) AS "consentHistory"
      FROM patient p WHERE p.facility_id = $1 AND p.patient_id = $2 AND p.deleted_at IS NULL
    `, [facilityId, id, processingPurpose]);
    if (!patient) throw new NotFoundException("Patient record not found.");
    return patient;
  }

  private async writeLinkedProfile(tx: PoolClient, actor: SessionUser, id: string, input: ProfileInput): Promise<void> {
    if (input.nextOfKin !== undefined) {
      await tx.query(`
        UPDATE next_of_kin SET superseded_at = now()
        WHERE facility_id = $1 AND patient_id = $2 AND superseded_at IS NULL
      `, [actor.facility.id, id]);
      if (input.nextOfKin) {
        const { name, relationship, phone } = input.nextOfKin;
        await tx.query(`
          INSERT INTO next_of_kin (facility_id, patient_id, name, relationship, phone) VALUES ($1, $2, $3, $4, $5)
        `, [actor.facility.id, id, name, relationship, phone]);
      }
    }
    if (input.consent) {
      const { status, policyVersion } = input.consent;
      await tx.query(`
        INSERT INTO consent (facility_id, patient_id, purpose, status, policy_version, recorded_by)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [actor.facility.id, id, processingPurpose, status, policyVersion, actor.id]);
      await this.audit(tx, actor, "patient.consent_recorded", id, { status });
    }
  }

  private async audit(
    tx: PoolClient, actor: SessionUser, action: string, id: string | null, details = {},
  ): Promise<void> {
    await tx.query(`
      INSERT INTO audit_log (facility_id, user_id, patient_id, action, entity, entity_id, details)
      VALUES ($1, $2, $3, $4, 'patient', $3, $5)
    `, [actor.facility.id, actor.id, id, action, details]);
  }
}
