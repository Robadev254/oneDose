import { useQuery } from "@tanstack/react-query";
import { Bell, HeartPulse } from "lucide-react";
import { Link } from "react-router-dom";
import { requestApi } from "../lib/api";
import type { SessionUser } from "../lib/identity";
import { techKey, techRoute, ticketApi } from "../lib/tech-services";

export function useTicketAttention(user: SessionUser) {
  return useQuery({
    queryKey: [...techKey, user.facility.id, user.id, "attention"],
    queryFn: ({ signal }) => requestApi<{ total: number }>(`${ticketApi}/attention`, { signal }),
    refetchInterval: 15_000,
    refetchOnWindowFocus: "always",
    retry: false,
  });
}

export function TicketAttention({ user }: { user: SessionUser }) {
  const attention = useTicketAttention(user);
  const total = attention.data?.total;
  const needsAttention = total !== undefined && total > 0;
  const Icon = needsAttention ? HeartPulse : Bell;
  const label = total === undefined ? "Support tickets" : total === 1
    ? "1 unresolved support ticket" : `${total} unresolved support tickets`;

  return (
    <Link to={`${techRoute}?status=active`}
      className={`ticket-attention${needsAttention ? " ticket-attention-active" : ""}`}>
      <Icon size={18} aria-hidden="true" />
      <span className="ticket-attention-label" aria-hidden="true">Support</span>
      {needsAttention && <span className="ticket-attention-count" aria-hidden="true">{total}</span>}
      <span className="sr-only" aria-live="polite">{label}</span>
    </Link>
  );
}
