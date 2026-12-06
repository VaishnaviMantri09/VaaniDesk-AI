import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DashboardLive } from "@/components/dashboard/dashboard-live";
import { DashboardView } from "@/components/dashboard/dashboard-view";
import { HOME_EXAMPLE_COMMANDS } from "@/components/dashboard/home-assistant-card";
import { SimulationSessionProvider } from "@/components/simulation/simulation-session";
import type { WorkspaceActivityItem } from "@/lib/activity";
import { listProducts } from "@/lib/data/inventory";
import { getCurrentMember, getWorkspace } from "@/lib/data/workspace";

const [products, workspace, member] = await Promise.all([listProducts(), getWorkspace(), getCurrentMember()]);
const productNames = Object.fromEntries(products.map((p) => [p.id, p.name]));

const render = (initialActivity?: readonly WorkspaceActivityItem[]) =>
  renderToStaticMarkup(
    <SimulationSessionProvider>
      <DashboardView
        workspace={{ name: workspace.name, city: workspace.city }}
        member={{ name: member.name }}
        productNames={productNames}
        initialActivity={initialActivity}
      />
    </SimulationSessionProvider>,
  );

const HTML = render([]);

const anchors = (html: string) => [...html.matchAll(/<a\s[^>]*>/g)].map((m) => m[0]);
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const ids = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]+)"`, "g"))].map((m) => m[1]);
const count = (html: string, text: string) => html.split(text).length - 1;

describe("simplified Home page", () => {
  it("welcomes the user, explains VaaniDesk in one sentence, and clearly labels Demo mode", () => {
    expect(count(HTML, "<h1")).toBe(1);
    expect(HTML).toMatch(/<h1[^>]*>Welcome, Priya<\/h1>/);
    expect(HTML).toContain("VaaniDesk is your voice-first AI assistant for inventory, field updates, and business information.");
    expect(HTML).toContain("Demo mode");
    expect(HTML).toContain("Sharma Traders");
  });

  it("centers on a prominent voice assistant card with Start talking and a text input fallback", () => {
    expect(HTML).toContain("How can I help you today?");
    expect(HTML).toContain("Ask about your business, update inventory, or record a field update.");
    const primary = anchors(HTML).filter((a) => attr(a, "data-primary-action") !== undefined);
    expect(primary).toHaveLength(1);
    expect(attr(primary[0], "href")).toBe("/assistant/live");
    expect(HTML).toContain("Start talking");
    expect(HTML).toContain('action="/assistant/live"');
    expect(HTML).toContain('name="q"');
  });

  it("offers three clickable example commands that prefill the assistant", () => {
    for (const example of HOME_EXAMPLE_COMMANDS) {
      const tag = anchors(HTML).find((a) => attr(a, "data-example-command") === example.id);
      expect(tag, example.id).toBeDefined();
      expect(attr(tag!, "href")).toBe(`/assistant/live?q=${encodeURIComponent(example.text)}`);
    }
  });

  it("provides exactly four clear quick actions", () => {
    const actions = ids(HTML, "data-quick-action");
    expect(actions).toEqual(["check-inventory", "record-update", "business-info", "track-dispatches"]);
    expect(HTML).toContain("Check inventory");
    expect(HTML).toContain("Record an update");
    expect(HTML).toContain("Find business information");
    expect(HTML).toContain("Track dispatches");
  });

  it("shows an honest empty state for new users with no fabricated activity", () => {
    expect(HTML).toContain("data-activity-empty");
    expect(HTML).toContain("No recent activity yet");
    expect(HTML).toContain("Actions you confirm with the assistant or record in your workspace will appear here.");
    expect(HTML).not.toContain("DSP-1042");
    expect(HTML).not.toContain("TKT-2045");
  });

  it("shows real recorded activity items when present", () => {
    const sampleItems: WorkspaceActivityItem[] = [
      {
        id: "stock-ADJ-1",
        title: "Inventory updated",
        summary: "Copper wire 2.5 sq mm FR: received 20, stock 64 → 84",
        status: "completed",
        statusLabel: "Completed",
        scopeLabel: "Local demo store",
        recordedAt: "2026-12-06T12:00:00+05:30",
        category: "inventory",
      },
    ];
    const html = render(sampleItems);
    expect(html).not.toContain("data-activity-empty");
    expect(html).toContain("Inventory updated");
    expect(html).toContain("Completed");
    expect(html).toContain("Local demo store");
  });

  it("keeps accessible heading structure and never nests links", () => {
    let depth = 0;
    for (const token of HTML.match(/<a\s|<\/a>/g) ?? []) {
      depth += token === "</a>" ? -1 : 1;
      expect(depth).toBeLessThanOrEqual(1);
    }
    expect(HTML).not.toMatch(/tabindex="[1-9]/);
    const sections = ids(HTML, "aria-labelledby");
    expect(sections.length).toBeGreaterThanOrEqual(3);
    for (const id of sections) expect(HTML).toMatch(new RegExp(`<h2 id="${id}"`));
  });

  it("renders DashboardLive without errors when there are no simulated edits", () => {
    const html = renderToStaticMarkup(
      <SimulationSessionProvider>
        <DashboardLive workspace={workspace} member={member} productNames={productNames} initialActivity={[]} />
      </SimulationSessionProvider>,
    );
    expect(html).toContain("How can I help you today?");
    expect(html).not.toContain("data-simulated-notice");
  });
});
