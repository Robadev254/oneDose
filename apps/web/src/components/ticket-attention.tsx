import { useQuery } from "@tanstack/react-query";
import { Bell, HeartPulse } from "lucide-react";
import { Link } from "react-router-dom";
import { requestApi } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import { techKey, techRoute, ticketApi } from "../lib/tech-services";

export function useTicketAttention(user: SessionUser) {
  return useQuery({
    queryKey: [...techKey, user.facility.id, user.id, "attention"],
    queryFn: ({ signal }) => requestApi<{ total: number; unclaimed: number }>(`${ticketApi}/attention`, { signal }),
    refetchInterval: 15_000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
}

export function TicketAttention({ user }: { user: SessionUser }) {
  const attention = useTicketAttention(user);
  const { total, unclaimed = 0 } = attention.data ?? {};
  const needsAttention = unclaimed > 0;
  const Icon = needsAttention ? HeartPulse : Bell;
  const label = total === undefined ? "Support tickets" : `Support tickets, ${total} unresolved, ${unclaimed} unclaimed`;

  return (
    <Link to={`${techRoute}?status=${needsAttention ? "unclaimed" : "active"}`} title={label}
      className={`ticket-attention${needsAttention ? " ticket-attention-active" : ""}`}>
      <Icon size={18} aria-hidden="true" />
      <span className="ticket-attention-label" aria-hidden="true">Support</span>
      {(total ?? 0) > 0 && <span className="ticket-attention-count" aria-hidden="true">{total}</span>}
      <span className="sr-only" aria-live="polite">{label}</span>
    </Link>
  );
}
