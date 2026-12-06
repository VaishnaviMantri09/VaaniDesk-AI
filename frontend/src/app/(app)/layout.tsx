import type { ReactNode } from "react";

import { AppShell } from "@/components/layout/app-shell";
import { SimulationSessionProvider } from "@/components/simulation/simulation-session";

export default function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    // Simulated stock adjustments, ticket updates and escalation decisions are shared by every app page
    // for as long as this tab stays in the app (in memory only). Dispatch status changes are saved in
    // the backend's local demo store and loaded back on every page load (persistDispatches).
    <SimulationSessionProvider persistDispatches>
      <AppShell>{children}</AppShell>
    </SimulationSessionProvider>
  );
}
