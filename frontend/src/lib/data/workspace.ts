import "server-only";

import { copy, findCopy } from "@/lib/data/sample";
import type { MemberId } from "@/lib/domain/common";
import type { TeamMember, Workspace } from "@/lib/domain/workspace";
import { CURRENT_MEMBER_ID, teamMembers, workspace } from "@/lib/mock/workspace";

export async function getWorkspace(): Promise<Workspace> {
  return copy(workspace);
}

/** The signed-in team member. Sample identity until authentication exists. */
export async function getCurrentMember(): Promise<TeamMember> {
  const member = findCopy(teamMembers, CURRENT_MEMBER_ID);
  if (!member) throw new Error(`Current member ${CURRENT_MEMBER_ID} is missing from the team.`);
  return member;
}

export async function listTeamMembers(): Promise<TeamMember[]> {
  return copy(teamMembers);
}

export async function getTeamMember(id: MemberId): Promise<TeamMember | null> {
  return findCopy(teamMembers, id);
}
