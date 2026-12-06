import type { LanguageCode, MemberId, WorkspaceId } from "@/lib/domain/common";

export type Workspace = {
  id: WorkspaceId;
  name: string;
  initials: string;
  industry: string;
  city: string;
  state: string;
  timeZone: "Asia/Kolkata";
  languages: LanguageCode[];
};

export const TEAM_ROLES = [
  "owner",
  "operations-manager",
  "warehouse",
  "delivery",
  "support",
] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  owner: "Owner",
  "operations-manager": "Operations manager",
  warehouse: "Warehouse",
  delivery: "Delivery",
  support: "Customer support",
};

export type TeamMember = {
  id: MemberId;
  name: string;
  initials: string;
  role: TeamRole;
  languages: LanguageCode[];
};

/** Supervisors review escalations: the owner and the operations manager. */
export function canSupervise(member: Pick<TeamMember, "role">): boolean {
  return member.role === "owner" || member.role === "operations-manager";
}

/** Roles that can be assigned support tickets. */
export function canHandleTickets(member: Pick<TeamMember, "role">): boolean {
  return member.role === "support" || canSupervise(member);
}

/** Roles that can be assigned a dispatch run. */
export function canDeliver(member: Pick<TeamMember, "role">): boolean {
  return member.role === "delivery";
}
