import { useQuery } from "@tanstack/react-query";
import type { HealthResponse } from "@onedose/shared";
import { readApi } from "../lib/api";

export function PlatformStatus() {
  const api = useQuery({
    queryKey: ["platform", "health"],
    queryFn: ({ signal }) => readApi<HealthResponse>("health", signal),
    refetchInterval: 15000,
  });
  const database = useQuery({
    queryKey: ["platform", "ready"],
    queryFn: ({ signal }) => readApi<{ status: "ready" }>("ready", signal),
    enabled: api.isSuccess,
    refetchInterval: 15000,
  });
  const status = api.isPending ? "Checking API"
    : api.isError ? "API unavailable"
    : database.isPending ? "Checking database"
    : database.isError ? "Database pending"
    : "API and database ready";

  return (
    <div className="platform-status" role="status">
      <span className={`status-dot ${api.isSuccess && database.isSuccess ? "on" : ""}`} aria-hidden="true" />
      <span>{status}</span>
    </div>
  );
}
