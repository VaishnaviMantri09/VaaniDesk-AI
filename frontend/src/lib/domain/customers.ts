import type { CustomerId, LanguageCode } from "@/lib/domain/common";

export const CUSTOMER_TYPES = ["contractor", "retailer", "builder", "institution"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  contractor: "Contractor",
  retailer: "Retailer",
  builder: "Builder",
  institution: "Institution",
};

/** How a customer is named next to a record: "Bhosale Electrical Works, Pune". */
export function customerLabel(customer: { name: string; city: string }): string {
  return `${customer.name}, ${customer.city}`;
}

/** A business customer. City-level location only: no street addresses or contact details. */
export type Customer = {
  id: CustomerId;
  name: string;
  contactName: string;
  type: CustomerType;
  city: string;
  state: string;
  preferredLanguage: LanguageCode;
};
