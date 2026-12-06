import type { ArticleId, DispatchId, EscalationId, ProductId, RecordKind, RecordRef, TicketId } from "@/lib/domain/common";
import {
  AudioLines,
  BookOpen,
  House,
  type LucideIcon,
  MessagesSquare,
  Package,
  ShieldCheck,
  Ticket,
  Truck,
} from "lucide-react";

export type AppRoute = {
  href: `/${string}`;
  /** Full name: expanded sidebar, breadcrumb, page heading, document title. */
  title: string;
  /** Compact name: tablet icon rail and mobile tab bar. */
  shortTitle: string;
  /** One-line summary: page header and meta description. */
  description: string;
  icon: LucideIcon;
};

/**
 * Single source of truth for the product's app routes. The sidebar, mobile navigation,
 * topbar, page headers and page metadata all read from here, so names never drift.
 */
export const appRoutes = {
  dashboard: {
    href: "/dashboard",
    title: "Home",
    shortTitle: "Home",
    description: "Voice-first AI assistant for inventory, field updates, and business information.",
    icon: House,
  },
  /** The live assistant (talk or type to the backend's tools): the assistant in the navigation. */
  liveAssistant: {
    href: "/assistant/live",
    title: "Assistant",
    shortTitle: "Assistant",
    description: "Talk or type to check stock, record updates, and find business information.",
    icon: AudioLines,
  },
  /** Example conversations to listen to (audio voiced with Gemini text-to-speech; nothing live). */
  assistant: {
    href: "/assistant",
    title: "Sample conversations",
    shortTitle: "Samples",
    description: "Listen to example calls in Marathi, Hindi and English, voiced with Gemini text-to-speech.",
    icon: MessagesSquare,
  },
  inventory: {
    href: "/inventory",
    title: "Inventory",
    shortTitle: "Inventory",
    description: "Search products, check stock levels, and update quantities.",
    icon: Package,
  },
  dispatches: {
    href: "/dispatches",
    title: "Dispatches",
    shortTitle: "Dispatches",
    description: "Plan, track and confirm outgoing shipments.",
    icon: Truck,
  },
  tickets: {
    href: "/tickets",
    title: "Support Tickets",
    shortTitle: "Tickets",
    description: "Manage customer issues from first report to resolution.",
    icon: Ticket,
  },
  knowledge: {
    href: "/knowledge",
    title: "Knowledge Base",
    shortTitle: "Knowledge",
    description: "The policies, product details and answers the assistant draws on.",
    icon: BookOpen,
  },
  supervisor: {
    href: "/supervisor",
    title: "Escalations",
    shortTitle: "Escalations",
    description: "Issues raised to a supervisor, and the decisions waiting on you.",
    icon: ShieldCheck,
  },
} as const satisfies Record<string, AppRoute>;

/**
 * The live assistant (talk or type to the backend's tools). It sits under /assistant, whose own
 * page replays recorded sample conversations.
 */
export const liveAssistantHref = appRoutes.liveAssistant.href;

/** A group without a label is shown first, with no heading (the everyday starting points). */
export type NavigationGroup = { label?: string; items: readonly AppRoute[] };

/** The three primary navigation destinations across desktop sidebar and mobile tab bar. */
export const primaryNavigation: readonly AppRoute[] = [
  appRoutes.dashboard,
  appRoutes.liveAssistant,
  appRoutes.inventory,
];

/** Operational modules shown in the sidebar under Operations. */
export const operationsNavigation: readonly AppRoute[] = [
  appRoutes.dispatches,
  appRoutes.tickets,
  appRoutes.supervisor,
];

/** Sidebar and drawer navigation groups. */
export const navigationGroups: readonly NavigationGroup[] = [
  { items: primaryNavigation },
  { label: "Operations", items: operationsNavigation },
];

/** Secondary workspace modules, kept out of the sidebar and accessible via the profile menu. */
export const moreWorkspaceRoutes: readonly AppRoute[] = [
  appRoutes.knowledge,
  appRoutes.assistant,
];

/** Mobile bottom tab bar: the same three primary destinations. */
export const mobileTabItems: readonly AppRoute[] = primaryNavigation;

const allRoutes: readonly AppRoute[] = Object.values(appRoutes);

/** True when `pathname` is `href` or a descendant of it (e.g. /inventory/123). */
export function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * The most specific of `routes` that contains `pathname`, so /assistant/live picks the live
 * assistant rather than the sample conversations at /assistant.
 */
export function bestMatch<T extends Pick<AppRoute, "href">>(pathname: string, routes: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const route of routes) {
    if (isActivePath(pathname, route.href) && (best === undefined || route.href.length > best.href.length)) best = route;
  }
  return best;
}

export function findRoute(pathname: string): AppRoute | undefined {
  return bestMatch(pathname, allRoutes);
}

/**
 * Extracts the record segment from a detail path under `route` (e.g. "/dispatches/DSP-1043" →
 * "DSP-1043"), or null on list/root pages. Safely decodes URI components.
 */
export function findRecordSegment(pathname: string, route: AppRoute | undefined): string | null {
  if (!route) return null;
  const prefix = `${route.href}/`;
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length).split("/")[0]?.trim();
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

/** True when `pathname` is inside the Operations workspace (Dispatches, Support Tickets, Escalations). */
export function isOperationsPath(pathname: string): boolean {
  return operationsNavigation.some((route) => isActivePath(pathname, route.href));
}

/** The module page that owns each kind of record (its title names the destination of a record link). */
export const RECORD_ROUTES: Record<RecordKind, AppRoute> = {
  product: appRoutes.inventory,
  dispatch: appRoutes.dispatches,
  ticket: appRoutes.tickets,
  knowledge: appRoutes.knowledge,
  "assistant-session": appRoutes.assistant,
  escalation: appRoutes.supervisor,
};

/** A product's detail page, e.g. /inventory/PRD-001. */
export function productHref(id: ProductId): string {
  return `${appRoutes.inventory.href}/${id}`;
}

/** A dispatch's detail page, e.g. /dispatches/DSP-1043. */
export function dispatchHref(id: DispatchId): string {
  return `${appRoutes.dispatches.href}/${id}`;
}

/** A ticket's detail page, e.g. /tickets/TKT-2041. */
export function ticketHref(id: TicketId): string {
  return `${appRoutes.tickets.href}/${id}`;
}

/** An escalation's page in the supervisor area, e.g. /supervisor/ESC-0032. */
export function escalationHref(id: EscalationId): string {
  return `${appRoutes.supervisor.href}/${id}`;
}

/** An SOP's page in the knowledge base, e.g. /knowledge/KB-003. */
export function knowledgeHref(id: ArticleId): string {
  return `${appRoutes.knowledge.href}/${id}`;
}

/** A sample conversation's page, e.g. /assistant/SES-0103. */
export function sampleConversationHref(id: string): string {
  return `${appRoutes.assistant.href}/${id}`;
}

/** One section of an SOP, e.g. /knowledge/KB-003#exceptions (anchors come from sectionAnchors). */
export function knowledgeSectionHref(id: ArticleId, anchor: string): string {
  return `${knowledgeHref(id)}#${anchor}`;
}

/**
 * Where a link to a record goes: its own page where the module has record pages (products,
 * dispatches, tickets, knowledge articles and escalations), otherwise the module page that owns it.
 */
export function recordHref(ref: RecordRef): string {
  switch (ref.kind) {
    case "product":
      return productHref(ref.id);
    case "dispatch":
      return dispatchHref(ref.id);
    case "ticket":
      return ticketHref(ref.id);
    case "knowledge":
      return knowledgeHref(ref.id);
    case "escalation":
      return escalationHref(ref.id);
    default:
      return RECORD_ROUTES[ref.kind].href;
  }
}
