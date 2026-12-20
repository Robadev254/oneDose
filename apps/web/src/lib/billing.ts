import { useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, commandFor, requestApi } from "./api";

export const billingKey = ["billing"] as const;
export const billingPath = "/modules/billing";
export const invoicePath = (id: string) => `${billingPath}/invoices/${encodeURIComponent(id)}`;
export type BillingScope = readonly string[];

export const invoiceLabels = {
  draft: "Draft", issued: "Issued", partially_paid: "Partially paid", paid: "Paid", void: "Void",
} as const;

export interface BillableVisit {
  id: string;
  number: string;
  openedAt: string;
  firstName: string;
  lastName: string;
  mrn: string;
  invoiceId: string | null;
}

export interface InvoiceSummary {
  id: string;
  number: string;
  visitNo: string;
  firstName: string;
  lastName: string;
  mrn: string;
  currency: string;
  createdAt: string;
  status: keyof typeof invoiceLabels;
  totalMinor: number;
  coveredMinor: number;
  patientMinor: number;
  paidMinor: number;
  creditedMinor: number;
  balanceMinor: number;
  pendingCredits: number;
}

export interface InvoiceLine {
  id: string;
  description: string;
  quantity: number;
  priceMinor: number;
  totalMinor: number;
}

export interface PaymentReceipt {
  id: string;
  number: string | null;
  amountMinor: number;
  method: "cash" | "mpesa" | "card" | "insurance";
  reference: string | null;
  status: "settled" | "pending" | "failed" | "reversed";
  paidAt: string | null;
  cashier: string | null;
}

export interface InvoiceCredit {
  id: string;
  amountMinor: number;
  status: "approved" | "pending" | "rejected";
  reason: string;
  requestedBy: string;
  decisionReason: string | null;
  decidedBy: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  revision: number;
  issuedAt: string | null;
  voidReason: string | null;
  lines: InvoiceLine[];
  payments: PaymentReceipt[];
  credits: InvoiceCredit[];
}

export interface ServicePrice {
  serviceId: string;
  code: string;
  name: string;
  priceMinor: number | null;
  effectiveFrom: string | null;
  nextPriceMinor: number | null;
  nextEffectiveFrom: string | null;
}

export interface BillingShift {
  id: string;
  cashier: string;
  openedAt: string;
  closedAt: string | null;
  openingMinor: number;
  expectedMinor: number;
  countedMinor: number | null;
  differenceMinor: number | null;
  cashMinor: number;
  mpesaMinor: number;
  note: string | null;
}

export function amountLabel(minor: number, currency = "KES") {
  return new Intl.NumberFormat("en-KE", { style: "currency", currency }).format(minor / 100);
}

export function amountMinor(raw: string) {
  if (!/^(?:\d{1,10}(?:\.\d{1,2})?|\.\d{1,2})$/.test(raw)) {
    throw new ApiError(400, "Enter an amount with up to two decimal places.");
  }
  const [whole, fraction = ""] = raw.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export function billingText(form: FormData, field: string) {
  return String(form.get(field) ?? "").trim();
}

interface BillingCommand {
  path: string;
  method?: "POST" | "PATCH" | "DELETE";
  body: () => object;
  idempotent?: boolean;
}

export function useBillingAction<T>(scope: BillingScope, onSaved: (result: T) => void) {
  const client = useQueryClient();
  const command = useRef<{ payload: string; commandId: string } | null>(null);
  return useMutation({
    gcTime: 0,
    mutationFn: ({ path, method = "POST", body, idempotent }: BillingCommand) => {
      const input = body();
      if (!idempotent) return requestApi<T>(`billing/${path}`, { method, body: input });
      command.current = commandFor(command.current, { path, input });
      return requestApi<T>(`billing/${path}`, { method, body: { ...input, requestId: command.current.commandId } });
    },
    onSuccess: async (result) => {
      command.current = null;
      await client.invalidateQueries({ queryKey: scope });
      onSaved(result);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void client.invalidateQueries({ queryKey: scope });
    },
  });
}
