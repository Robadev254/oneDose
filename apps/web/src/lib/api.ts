import { apiPrefix } from "@onedose/shared";
import { recordTechnicalFailure, techReference } from "./tech-services";

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly payload?: unknown, readonly reference: string | null = null) {
    super(message);
  }
}

export async function requestApi<T>(route: string, options: {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: object;
  signal?: AbortSignal;
} = {}): Promise<T> {
  const { method = "GET", body, signal } = options;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method !== "GET") headers["X-OneDose-Request"] = "1";
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(`${apiPrefix}/${route}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    signal,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    recordTechnicalFailure(route, null);
    throw new ApiError(0, "Could not reach OneDose. Check your connection and try again.");
  });
  const reference = techReference(response.headers.get("X-Request-ID"));
  if (!response.ok) {
    const payload: { message?: unknown } | null = await response.json().catch(() => null);
    const message = payload?.message;
    const detail = Array.isArray(message) ? message.filter((item): item is string => typeof item === "string").join(" ") : message;
    if (response.status >= 500) recordTechnicalFailure(route, reference);
    throw new ApiError(response.status, typeof detail === "string" && detail && response.status < 500
      ? detail
      : "OneDose could not complete the request. Try again.", response.status < 500 ? payload : undefined, response.status >= 500 ? reference : null);
  }
  if (response.status === 204) return undefined as T;
  return response.json().catch((error: unknown) => {
    if (signal?.aborted) throw error;
    recordTechnicalFailure(route, reference);
    throw new ApiError(502, "OneDose returned an unexpected response. Try again.", undefined, reference);
  }) as Promise<T>;
}

export function readApi<T>(route: string, signal?: AbortSignal): Promise<T> {
  return requestApi<T>(route, { signal });
}

export function requestError(error: unknown): string {
  return error instanceof ApiError ? [error.message, error.reference && `Error reference ${error.reference}.`].filter(Boolean).join(" ") : "OneDose could not complete the request. Check your connection and try again.";
}

export function commandFor(previous: { payload: string; commandId: string } | null, body: object) {
  const payload = JSON.stringify(body);
  return previous?.payload === payload ? previous : { payload, commandId: crypto.randomUUID() };
}
