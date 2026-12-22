import { techAreas } from "@onedose/shared";
import type { TechArea } from "@onedose/shared";
import { ArrowLeft, ArrowRight, ChevronRight, ClipboardList, MonitorCog, Search, Wrench } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { techReportRoute, techRoute, techServicesRoute, techTicketsRoute } from "../lib/tech-services";

const serviceGroups = [
  {
    title: "OneDose applications",
    icon: MonitorCog,
    areas: ["registration", "scheduling", "ehr", "lab", "radiology", "pharmacy", "billing", "admin"],
  },
  {
    title: "Accounts and equipment",
    icon: Wrench,
    areas: ["account", "network", "device", "general", "tech_services"],
  },
] as const satisfies ReadonlyArray<{ title: string; icon: typeof Wrench; areas: readonly TechArea[] }>;

export function SupportHome({ canTriage }: { canTriage: boolean }) {
  return <div className="page-stack">
    <section className="support-hero" aria-labelledby="support-title">
      <div className="support-hero-content">
        <h1 id="support-title">ICT Support</h1>
        <p>Get help with OneDose, your account or workplace equipment. Choose a service to create a ticket, or follow up on an existing report.</p>
        <div className="support-actions">
          <Link className="primary-link" to={techServicesRoute}>
            Create now <ArrowRight size={18} aria-hidden="true" />
          </Link>
          <Link className="support-hero-secondary" to={techTicketsRoute}>
            {canTriage ? "Open ticket queue" : "Check ticket status"}
          </Link>
        </div>
      </div>
    </section>
  </div>;
}

export function SupportServices({ canTriage }: { canTriage: boolean }) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const groups = serviceGroups.map((group) => ({
    ...group,
    areas: group.title.toLowerCase().includes(query)
      ? group.areas
      : group.areas.filter((area) => techAreas[area].toLowerCase().includes(query)),
  })).filter((group) => group.areas.length);
  const ticketAction = canTriage ? "Open ticket queue" : "Check ticket status";
  const showTickets = `ticket status ${ticketAction}`.toLowerCase().includes(query);

  return <div className="page-stack support-catalog">
    <Link className="back-link" to={techRoute}><ArrowLeft size={17} aria-hidden="true" /> Back to ICT Support</Link>
    <header className="support-catalog-header">
      <h1>Support services</h1>
      <p>Choose the affected area to create a ticket or look up a report you’ve already submitted.</p>
    </header>
    <label className="support-service-search">
      <Search size={19} aria-hidden="true" />
      <span className="sr-only">Search support services</span>
      <input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)}
        placeholder="Search support services" />
    </label>
    <div className="support-catalog-grid">
      {groups.map(({ title, icon: Icon, areas }) => <section className="panel support-service-card" key={title}>
        <h2><Icon size={20} aria-hidden="true" />{title}</h2>
        <ul>
          {areas.map((area) => <li key={area}>
            <Link to={`${techReportRoute}?area=${area}`}>{techAreas[area]}<ChevronRight size={18} aria-hidden="true" /></Link>
          </li>)}
        </ul>
      </section>)}
      {showTickets && <section className="panel support-service-card">
        <h2><ClipboardList size={20} aria-hidden="true" />Ticket status</h2>
        <ul><li><Link to={techTicketsRoute}>{ticketAction}<ChevronRight size={18} aria-hidden="true" /></Link></li></ul>
      </section>}
    </div>
    {!groups.length && !showTickets && <p role="status">No support services match your search.</p>}
  </div>;
}
