import type { CustomerId, ISODateTime, MemberId, ProductId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import type { DispatchItem, DispatchMember } from "@/lib/domain/dispatches";
import type { Product } from "@/lib/domain/inventory";
import { canDeliver } from "@/lib/domain/workspace";

/*
 * Creating a dispatch (Scope A): client-side validation mirroring backend/app/services/operations.py.
 */

export const MAX_DISPATCH_QUANTITY = 100_000;
const ORDER_REF_PATTERN = /^SO-[A-Za-z0-9-]+$/;

export type DispatchItemDraft = {
  productId: string;
  quantity: string;
};

export type NewDispatchDraft = {
  customerId: string;
  orderRef: string;
  destinationCity: string;
  destinationState: string;
  items: DispatchItemDraft[];
  assigneeId: string;
  deliveryWindow: "today-afternoon" | "tomorrow-morning" | "tomorrow-evening";
};

export const EMPTY_DISPATCH_DRAFT: NewDispatchDraft = {
  customerId: "",
  orderRef: "",
  destinationCity: "",
  destinationState: "Maharashtra",
  items: [{ productId: "", quantity: "10" }],
  assigneeId: "",
  deliveryWindow: "today-afternoon",
};

export type NewDispatchField = "customer" | "orderRef" | "destination" | "items" | "assignee";
export type NewDispatchErrors = Partial<Record<NewDispatchField, string>>;

export type NewDispatch = {
  customerId: CustomerId;
  orderRef: string | null;
  destinationCity: string;
  destinationState: string;
  items: DispatchItem[];
  assigneeId: MemberId | null;
  scheduledFor: ISODateTime;
  expectedBy: ISODateTime;
};

export type NewDispatchContext = {
  customers: readonly Pick<Customer, "id" | "city" | "state">[];
  products: readonly Pick<Product, "id">[];
  members: readonly DispatchMember[];
  asOf: ISODateTime;
};

export const DELIVERY_WINDOW_LABELS: Record<NewDispatchDraft["deliveryWindow"], string> = {
  "today-afternoon": "Today afternoon (due 18:00 IST)",
  "tomorrow-morning": "Tomorrow morning (due 13:00 IST)",
  "tomorrow-evening": "Tomorrow evening (due 18:00 IST)",
};

const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
const hasText = (value: string) => /[\p{L}\p{N}]/u.test(value);

/** Derives IST schedule & expected delivery timestamps relative to the sample snapshot date. */
export function resolveDeliveryWindow(
  window: NewDispatchDraft["deliveryWindow"],
  asOf: ISODateTime,
): { scheduledFor: ISODateTime; expectedBy: ISODateTime } {
  const datePart = asOf.slice(0, 10);
  const tzPart = asOf.slice(19) || "+05:30";
  const [y, m, d] = datePart.split("-").map(Number);
  const nextDay = new Date(Date.UTC(y, m - 1, d + 1));
  const tomorrow = nextDay.toISOString().slice(0, 10);

  switch (window) {
    case "today-afternoon":
      return {
        scheduledFor: `${datePart}T13:00:00${tzPart}`,
        expectedBy: `${datePart}T18:00:00${tzPart}`,
      };
    case "tomorrow-morning":
      return {
        scheduledFor: `${tomorrow}T08:00:00${tzPart}`,
        expectedBy: `${tomorrow}T13:00:00${tzPart}`,
      };
    case "tomorrow-evening":
      return {
        scheduledFor: `${tomorrow}T13:00:00${tzPart}`,
        expectedBy: `${tomorrow}T18:00:00${tzPart}`,
      };
  }
}

export function validateNewDispatch(
  draft: NewDispatchDraft,
  context: NewDispatchContext,
): { ok: true; dispatch: NewDispatch } | { ok: false; errors: NewDispatchErrors } {
  const errors: NewDispatchErrors = {};

  const customer = context.customers.find((c) => c.id === draft.customerId);
  if (!customer) errors.customer = "Choose a customer.";

  const normalizedRef = normalize(draft.orderRef);
  if (normalizedRef !== "" && !ORDER_REF_PATTERN.test(normalizedRef)) {
    errors.orderRef = "Order reference must start with SO- (for example, SO-5100), or leave it blank to auto-generate.";
  }

  const city = normalize(draft.destinationCity || customer?.city || "");
  const state = normalize(draft.destinationState || customer?.state || "Maharashtra");
  if (!hasText(city) || !hasText(state)) {
    errors.destination = "Enter both destination city and state.";
  }

  const productIds = new Set(context.products.map((p) => p.id));
  const seen = new Set<string>();
  const items: DispatchItem[] = [];
  if (draft.items.length === 0) {
    errors.items = "Add at least one product line.";
  } else {
    for (const row of draft.items) {
      if (!row.productId || !productIds.has(row.productId as ProductId)) {
        errors.items = "Choose a valid product for every line.";
        break;
      }
      if (seen.has(row.productId)) {
        errors.items = "Each product can only be listed once per dispatch.";
        break;
      }
      const parsedQty = Number(row.quantity);
      if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > MAX_DISPATCH_QUANTITY) {
        errors.items = `Enter a whole quantity between 1 and ${MAX_DISPATCH_QUANTITY.toLocaleString("en-IN")}.`;
        break;
      }
      seen.add(row.productId);
      items.push({ productId: row.productId as ProductId, quantity: parsedQty });
    }
  }

  let assigneeId: MemberId | null = null;
  if (draft.assigneeId !== "") {
    const member = context.members.find((m) => m.id === draft.assigneeId);
    if (!member || !canDeliver(member)) {
      errors.assignee = "Choose a delivery team member, or leave delivery staff unassigned.";
    } else {
      assigneeId = member.id;
    }
  }

  if (!customer || Object.keys(errors).length > 0) return { ok: false, errors };

  const { scheduledFor, expectedBy } = resolveDeliveryWindow(draft.deliveryWindow, context.asOf);
  return {
    ok: true,
    dispatch: {
      customerId: customer.id,
      orderRef: normalizedRef === "" ? null : normalizedRef,
      destinationCity: city,
      destinationState: state,
      items,
      assigneeId,
      scheduledFor,
      expectedBy,
    },
  };
}
