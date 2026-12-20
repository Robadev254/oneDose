import {
  BedDouble, Bell, CalendarDays, ChartNoAxesColumn, ClipboardList, ClipboardPlus,
  FlaskConical, Package, Pill, Receipt, ScanLine, Settings2, Stethoscope, UserRound, Wrench,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ModuleId } from "@onedose/shared";

export const moduleIcons: Record<ModuleId, LucideIcon> = {
  registration: ClipboardPlus,
  scheduling: CalendarDays,
  ehr: Stethoscope,
  adt: BedDouble,
  tasks: ClipboardList,
  pharmacy: Pill,
  lab: FlaskConical,
  radiology: ScanLine,
  billing: Receipt,
  inventory: Package,
  reports: ChartNoAxesColumn,
  admin: Settings2,
  notifications: Bell,
  "tech-services": Wrench,
  portal: UserRound,
};
