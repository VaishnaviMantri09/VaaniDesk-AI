import { describe, expect, it } from "vitest";

import {
  appRoutes,
  findRecordSegment,
  findRoute,
  isOperationsPath,
  mobileTabItems,
  moreWorkspaceRoutes,
  navigationGroups,
  operationsNavigation,
  primaryNavigation,
} from "@/lib/navigation";

describe("simplified navigation structure", () => {
  it("uses 3 primary items plus Dispatches, Support Tickets, and Escalations in the sidebar", () => {
    expect(primaryNavigation.map((r) => [r.title, r.href])).toEqual([
      ["Home", "/dashboard"],
      ["Assistant", "/assistant/live"],
      ["Inventory", "/inventory"],
    ]);
    expect(operationsNavigation.map((r) => [r.title, r.href])).toEqual([
      ["Dispatches", "/dispatches"],
      ["Support Tickets", "/tickets"],
      ["Escalations", "/supervisor"],
    ]);
    expect(navigationGroups).toHaveLength(2);
    expect(navigationGroups[0].items).toEqual(primaryNavigation);
    expect(navigationGroups[1]).toEqual({ label: "Operations", items: operationsNavigation });
    expect(mobileTabItems).toEqual(primaryNavigation);
  });

  it("keeps remaining secondary tools in the profile menu and removes /settings and /activity", () => {
    expect(moreWorkspaceRoutes.map((r) => r.href)).toEqual([
      "/knowledge",
      "/assistant",
    ]);
    expect(findRoute("/settings")).toBeUndefined();
    expect(findRoute("/activity")).toBeUndefined();
    // Every remaining route still resolves cleanly.
    for (const path of [
      "/dashboard",
      "/assistant/live",
      "/assistant",
      "/inventory",
      "/inventory/PRD-001",
      "/dispatches",
      "/dispatches/DSP-1043",
      "/tickets",
      "/tickets/TKT-2041",
      "/knowledge",
      "/knowledge/KB-001",
      "/supervisor",
      "/supervisor/ESC-0031",
    ]) {
      expect(findRoute(path), path).toBeDefined();
    }
  });

  it("extracts record segments for detail breadcrumbs and identifies Operations paths", () => {
    expect(findRecordSegment("/dispatches", appRoutes.dispatches)).toBeNull();
    expect(findRecordSegment("/dispatches/DSP-1043", appRoutes.dispatches)).toBe("DSP-1043");
    expect(findRecordSegment("/tickets/TKT-5001", appRoutes.tickets)).toBe("TKT-5001");
    expect(findRecordSegment("/supervisor/ESC-0031", appRoutes.supervisor)).toBe("ESC-0031");
    expect(findRecordSegment("/assistant/live", appRoutes.liveAssistant)).toBeNull();

    expect(isOperationsPath("/dispatches")).toBe(true);
    expect(isOperationsPath("/dispatches/DSP-1043")).toBe(true);
    expect(isOperationsPath("/tickets")).toBe(true);
    expect(isOperationsPath("/supervisor/ESC-0032")).toBe(true);
    expect(isOperationsPath("/inventory")).toBe(false);
    expect(isOperationsPath("/dashboard")).toBe(false);
  });
});
