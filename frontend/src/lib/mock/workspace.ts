import "server-only";

import type { MemberId } from "@/lib/domain/common";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";

/*
 * FICTIONAL SAMPLE DATA. Sharma Traders and every person below are invented for demonstration.
 * Any resemblance to real businesses or people is coincidental.
 */

export const workspace: Workspace = {
  id: "WS-001",
  name: "Sharma Traders",
  initials: "ST",
  industry: "Electrical and hardware wholesale",
  city: "Pune",
  state: "Maharashtra",
  timeZone: "Asia/Kolkata",
  languages: ["mr-IN", "hi-IN", "en-IN"],
};

export const teamMembers: TeamMember[] = [
  { id: "TM-01", name: "Priya Sharma", initials: "PS", role: "owner", languages: ["en-IN", "hi-IN", "mr-IN"] },
  { id: "TM-02", name: "Rahul Deshmukh", initials: "RD", role: "operations-manager", languages: ["mr-IN", "hi-IN", "en-IN"] },
  { id: "TM-03", name: "Sunil Jadhav", initials: "SJ", role: "warehouse", languages: ["mr-IN", "hi-IN"] },
  { id: "TM-04", name: "Ganesh Pawar", initials: "GP", role: "delivery", languages: ["mr-IN", "hi-IN"] },
  { id: "TM-05", name: "Imran Shaikh", initials: "IS", role: "delivery", languages: ["hi-IN", "mr-IN"] },
  { id: "TM-06", name: "Sneha Kulkarni", initials: "SK", role: "support", languages: ["mr-IN", "en-IN", "hi-IN"] },
  { id: "TM-07", name: "Anjali Verma", initials: "AV", role: "support", languages: ["hi-IN", "en-IN"] },
  { id: "TM-08", name: "Amit Gaikwad", initials: "AG", role: "delivery", languages: ["mr-IN", "hi-IN"] },
];

/** The signed-in user until authentication exists (a later phase). */
export const CURRENT_MEMBER_ID: MemberId = "TM-01";
