"use client";

import { DashboardView, type DashboardViewProps } from "@/components/dashboard/dashboard-view";
import { SimulatedChangesNotice } from "@/components/simulation/simulated-changes-notice";

type DashboardLiveProps = Omit<DashboardViewProps, "notice">;

/**
 * Wraps the Home view with the simulated-changes notice when this tab holds in-memory edits.
 */
export function DashboardLive(props: DashboardLiveProps) {
  return <DashboardView {...props} notice={<SimulatedChangesNotice />} />;
}
