import "server-only";

import { copy, findCopy } from "@/lib/data/sample";
import type { CustomerId } from "@/lib/domain/common";
import type { Customer } from "@/lib/domain/customers";
import { customers } from "@/lib/mock/customers";

export async function listCustomers(): Promise<Customer[]> {
  return copy(customers);
}

export async function getCustomer(id: CustomerId): Promise<Customer | null> {
  return findCopy(customers, id);
}
