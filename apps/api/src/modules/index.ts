import { IdentityModule } from "./identity/identity.module.js";
import { RegistrationModule } from "./registration/registration.module.js";
import { SchedulingModule } from "./scheduling/scheduling.module.js";
import { AdtModule } from "./adt/adt.module.js";
import { EhrModule } from "./ehr/ehr.module.js";
import { LabModule } from "./lab/lab.module.js";
import { RadiologyModule } from "./radiology/radiology.module.js";
import { PharmacyModule } from "./pharmacy/pharmacy.module.js";
import { InventoryModule } from "./inventory/inventory.module.js";
import { BillingModule } from "./billing/billing.module.js";
import { TasksModule } from "./tasks/tasks.module.js";
import { ReportsModule } from "./reports/reports.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { TechServicesModule } from "./tech-services/tech-services.module.js";
import { PortalModule } from "./portal/portal.module.js";

export const domainModules = [
  IdentityModule,
  RegistrationModule,
  SchedulingModule,
  AdtModule,
  EhrModule,
  LabModule,
  RadiologyModule,
  PharmacyModule,
  InventoryModule,
  BillingModule,
  TasksModule,
  ReportsModule,
  NotificationsModule,
  PortalModule,
  TechServicesModule,
];
