import { ConflictException } from "@nestjs/common";
import type { PoolClient } from "pg";

export async function verifyPatient(tx: PoolClient, patientScope: { facilityId: string; patientId: string },
  input: { mrn: string; identityCheck: string }) {
  const { rows: [patient] } = await tx.query<{ mrn: string; dob: string | null; name: string }>(`
    SELECT mrn, dob::text, concat_ws(' ', first_name, last_name) AS name
    FROM patient WHERE facility_id=$1 AND patient_id=$2
  `, [patientScope.facilityId, patientScope.patientId]);
  const normalizeName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
  if (!patient || patient.mrn.toUpperCase() !== input.mrn.toUpperCase()
      || (patient.dob ? patient.dob !== input.identityCheck : normalizeName(patient.name) !== normalizeName(input.identityCheck))) {
    throw new ConflictException("The two patient identifiers must match this record.");
  }
}
