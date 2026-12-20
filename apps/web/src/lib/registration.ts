import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { requestApi, requestError } from "./api";

export const registrationKey = ["registration"] as const;
export const registrationPath = "/modules/registration";
export type RegistrationScope = readonly string[];

export interface PatientSummary {
  id: string;
  mrn: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  sex: "female" | "male" | "other" | "unknown";
  identityStatus: "verified" | "temporary";
  status: "active" | "merged" | "deceased";
}

export interface NextOfKin {
  name: string;
  relationship: string;
  phone?: string | null;
}

export interface ConsentDecision {
  status: "granted" | "declined" | "withdrawn";
  policyVersion: string;
}

export interface PatientDetail extends PatientSummary {
  phone: string | null;
  address: string | null;
  county: string | null;
  hasNationalId: boolean;
  hasBirthCertificate: boolean;
  shaMemberNo: string | null;
  payerId: string | null;
  nextOfKin: NextOfKin | null;
  consentHistory: (ConsentDecision & { recordedAt: string })[];
  mergedInto: string | null;
  version: number;
}

export interface Payer {
  id: string;
  name: string;
  type: string;
}

export interface DuplicateMatch {
  patient: PatientSummary;
  strength: "exact" | "possible";
}

export const fullName = (patient: PatientSummary) => `${patient.firstName} ${patient.lastName}`;
export const patientPath = (patientId: string) => `${registrationPath}/${encodeURIComponent(patientId)}`;
const dateOfBirth = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeZone: "UTC" });
export const displayBirthDate = (date: string | null) => date ? dateOfBirth.format(new Date(date)) : "Unknown";

export function usePatientSearch(scope: RegistrationScope, query: string, page: number, enabled = true) {
  const params = new URLSearchParams({ page: String(page) });
  if (query) params.set("query", query);
  return useQuery({
    queryKey: [...scope, "search", query, page],
    queryFn: ({ signal }) => requestApi<{ patients: PatientSummary[]; total: number }>(`patients?${params}`, { signal }),
    enabled,
    gcTime: 0,
  });
}

export function usePayers(scope: RegistrationScope) {
  return useQuery({
    queryKey: [...scope, "payers"],
    queryFn: ({ signal }) => requestApi<Payer[]>("patients/payers", { signal }),
    gcTime: 0,
  });
}

export function usePatientAction() {
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => controller.current?.abort(), []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const next = new AbortController();
    controller.current = next;
    setError("");
    setBusy(true);
    try {
      await operation(next.signal);
    } catch (cause) {
      if (!next.signal.aborted) setError(requestError(cause));
    } finally {
      controller.current = null;
      if (!next.signal.aborted) setBusy(false);
    }
  }

  return { busy, error, run };
}
