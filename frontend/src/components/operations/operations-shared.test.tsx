import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const pathnameMock = vi.fn(() => "/dispatches");

vi.mock("next/navigation", () => ({
  usePathname: () => pathnameMock(),
}));

import { AppTopbar } from "@/components/layout/app-topbar";
import { ClearFiltersButton, OperationsResultBar, OperationsSearchInput } from "@/components/operations/filter-controls";

const WORKSPACE = { name: "Shree Shakti Traders", initials: "SS" };
const MEMBER = { name: "Priya Sharma", initials: "PS", role: "owner" as const };

describe("Operations shared controls", () => {
  it("includes the mobile navigation drawer trigger and record breadcrumbs in AppTopbar", () => {
    pathnameMock.mockReturnValue("/dispatches/DSP-1043");
    const html = renderToStaticMarkup(<AppTopbar workspace={WORKSPACE} member={MEMBER} />);
    expect(html).toContain('aria-label="Open navigation menu"');
    expect(html).toContain('data-breadcrumb-record="DSP-1043"');
    expect(html).toContain('href="/dispatches"');
    expect(html).toContain("DSP-1043");
  });

  it("renders the shared search, Clear button and a screen-reader-only result count", () => {
    const search = renderToStaticMarkup(
      <OperationsSearchInput id="q" label="Search dispatches" value="" placeholder="Search dispatches..." onChange={() => {}} />,
    );
    expect(search).toContain('type="search"');
    expect(search).toContain("Search dispatches");
    expect(renderToStaticMarkup(<ClearFiltersButton onClick={() => {}} />)).toContain("Clear");
    const count = renderToStaticMarkup(<OperationsResultBar shown={3} total={7} noun="dispatches" />);
    expect(count).toContain('role="status"');
    expect(count).toContain("sr-only");
    expect(count).toContain("Showing 3 of 7 dispatches");
  });
});
