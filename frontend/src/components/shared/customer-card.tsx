import { LANGUAGE_LABELS } from "@/lib/domain/common";
import { type Customer, CUSTOMER_TYPE_LABELS } from "@/lib/domain/customers";

/**
 * Who a record is for: a dispatch's or a ticket's customer. Text only: customers have no page of
 * their own yet. `headingId` names the panel, so each page keeps its own stable ID.
 */
export function CustomerCard({ customer, customerId, headingId }: { customer: Customer | null; customerId: string; headingId: string }) {
  return (
    <section aria-labelledby={headingId} data-customer-panel="" className="h-fit min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <h2 id={headingId} className="font-heading text-base font-semibold tracking-tight">
        Customer
      </h2>
      {customer ? (
        <dl className="mt-3 divide-y text-sm">
          {[
            ["Name", customer.name],
            ["Type", CUSTOMER_TYPE_LABELS[customer.type]],
            ["Location", `${customer.city}, ${customer.state}`],
            ["Contact", customer.contactName],
            ["Preferred language", LANGUAGE_LABELS[customer.preferredLanguage]],
          ].map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2.5">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium text-pretty">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">The customer record ({customerId}) is not available.</p>
      )}
    </section>
  );
}
