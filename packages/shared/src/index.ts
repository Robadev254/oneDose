export const apiPrefix = "/api/v1";
export const staffLoginFailureLimit = 3;

export const facilityDefaults = {
  timezone: "Africa/Nairobi",
  currency: "KES",
  locale: "en-KE",
} as const;

export const roles = {
  registrar: "Receptionist",
  nurse: "Nurse",
  doctor: "Doctor",
  pharmacist: "Pharmacist",
  lab: "Lab technologist",
  radiology: "Radiology",
  billing: "Billing officer",
  inventory: "Store officer",
  manager: "Facility manager",
  admin: "Administrator",
  tech: "Tech Services",
  patient: "Patient",
} as const;

export type Role = keyof typeof roles;

export const techAreas = {
  general: "General", account: "Sign-in and accounts", registration: "Registration", scheduling: "Appointments and queues",
  ehr: "Clinical EHR", lab: "Laboratory", radiology: "Radiology", pharmacy: "Pharmacy", billing: "Billing",
  admin: "Administration", tech_services: "Tech Services", network: "Network or connection", device: "Printer or device",
} as const;

export type TechArea = keyof typeof techAreas;

export function canReportTechnicalIssue(role: string) {
  return role !== "patient" && Object.hasOwn(roles, role);
}

export function canTriageTechnicalIssue(role: string, permissions: readonly string[]) {
  return (role === "tech" && permissions.includes("tech_services")) || (role === "admin" && permissions.includes("admin"));
}

export const notificationStatuses = { queued: "Queued", sent: "Sent", failed: "Failed", cancelled: "Cancelled" } as const;
export const notificationChannels = { in_app: "In app", email: "Email", sms: "SMS" } as const;

export interface NotificationLogEntry {
  id: string;
  channel: keyof typeof notificationChannels;
  template: string;
  status: keyof typeof notificationStatuses;
  createdAt: string;
}

export interface DemoPortalSnapshot {
  patient: { name: string; reference: string; email: string };
  appointments: { department: string; startsAt: string; status: string }[];
  results: { title: string; releasedAt: string; summary: string }[];
  invoices: { reference: string; status: string; currency: string; total: number; paid: number }[];
}

export type ModuleGroup = "Front office" | "Clinical" | "Departments" | "Operations" | "System";

interface ModuleDefinition {
  id: string;
  title: string;
  group: ModuleGroup;
  phase: 1 | 2 | 3;
  roles: readonly Role[];
  description: string;
  views: readonly string[];
}

export const modules = [
  {
    id: "registration", title: "Registration", group: "Front office", phase: 1, roles: ["registrar", "admin"],
    description: "Find the right patient, review possible matches, and register a visit with a verified identity.",
    views: ["Patient search", "New patient", "Duplicate review", "Consent and coverage"],
  },
  {
    id: "scheduling", title: "Appointments", group: "Front office", phase: 1, roles: ["registrar", "doctor", "nurse", "admin"],
    description: "Manage clinician schedules, patient booking, arrivals, and queues by department.",
    views: ["Appointments", "Service queues", "Book appointment", "Walk-in check-in"],
  },
  {
    id: "ehr", title: "Clinical EHR", group: "Clinical", phase: 1, roles: ["doctor", "nurse"],
    description: "Work from a patient chart with a consistent identity and allergy banner.",
    views: ["Clinical worklist", "Clinical notes", "Vitals", "Allergies", "Visit history", "Orders & prescriptions", "Results"],
  },
  {
    id: "adt", title: "Inpatient ADT", group: "Clinical", phase: 2, roles: ["nurse", "doctor", "registrar"],
    description: "Coordinate admissions, bed occupancy, transfers, and safe discharge.",
    views: ["Ward board", "Admission requests", "Admissions", "Transfers", "Discharge", "Handoffs"],
  },
  {
    id: "tasks", title: "Tasks", group: "Clinical", phase: 2, roles: ["nurse", "doctor"],
    description: "Assign and track inpatient work by priority, owner, and due time.",
    views: ["My care tasks", "Admission tasks", "Task history"],
  },
  {
    id: "pharmacy", title: "Pharmacy", group: "Departments", phase: 1, roles: ["pharmacist"],
    description: "Review signed prescriptions, dispense from eligible batches, and record medication stock.",
    views: ["Prescription queue", "Prescription review", "Batch selection", "Dispense history", "Medication stock"],
  },
  {
    id: "lab", title: "Laboratory", group: "Departments", phase: 2, roles: ["lab"],
    description: "Receive orders, track specimens, and verify results with a second operator.",
    views: ["Laboratory worklist", "Specimen custody", "Analyte search", "Result drafts", "Independent verification", "Amendments"],
  },
  {
    id: "radiology", title: "Radiology", group: "Departments", phase: 2, roles: ["radiology"],
    description: "Schedule imaging orders, link studies, and publish signed reports.",
    views: ["Radiology worklist", "Study schedule", "Study performance", "Report draft", "Report signature", "Addenda"],
  },
  {
    id: "billing", title: "Billing & Cashier", group: "Operations", phase: 1, roles: ["billing", "admin"],
    description: "Issue invoices, record payments and credits, and reconcile cash shifts.",
    views: ["Invoices", "Visit charges", "Cash shifts", "Service prices"],
  },
  {
    id: "inventory", title: "Inventory", group: "Operations", phase: 2, roles: ["inventory", "pharmacist", "manager", "admin"],
    description: "Track lots, procure and receive stock, and review inventory changes.",
    views: ["Stock and expiry", "Purchase orders", "Goods receipts", "Stock approvals", "Movement history"],
  },
  {
    id: "reports", title: "Reports", group: "Operations", phase: 1, roles: ["manager", "admin", "doctor"],
    description: "Review clinical, financial, and operational measures within the permitted facility scope.",
    views: ["Operations", "Inventory", "Financial activity", "CSV export"],
  },
  {
    id: "admin", title: "Administration", group: "System", phase: 1, roles: ["admin"],
    description: "Manage facility settings, user access, and audit review.",
    views: ["Users", "Roles and permissions", "Facility settings", "Audit history"],
  },
  {
    id: "notifications", title: "Notifications", group: "System", phase: 2, roles: ["admin", "manager"],
    description: "Monitor support alerts and notification delivery statuses.",
    views: ["Support alerts", "Delivery queue"],
  },
  {
    id: "tech-services", title: "Tech Services", group: "System", phase: 1,
    roles: ["registrar", "nurse", "doctor", "pharmacist", "lab", "radiology", "billing", "inventory", "manager", "admin", "tech"],
    description: "Report technical problems and follow their resolution.",
    views: ["Support tickets", "Report a problem", "Ticket history"],
  },
  {
    id: "portal", title: "Patient Portal", group: "System", phase: 3, roles: ["patient"],
    description: "Give patients access to appointments and records released to their account.",
    views: ["Appointments", "Released results", "Invoices", "Account and access"],
  },
] as const satisfies readonly ModuleDefinition[];

export type Module = (typeof modules)[number];
export type ModuleId = Module["id"];

export interface HealthResponse {
  status: "ok";
  service: "onedose-api";
}
