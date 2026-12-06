import "server-only";

import type { Customer } from "@/lib/domain/customers";

/*
 * FICTIONAL SAMPLE DATA. Invented customer businesses and contacts, city-level locations only.
 * No phone numbers, email addresses, GST numbers or street addresses. Any resemblance to real
 * businesses or people is coincidental.
 */

export const customers: Customer[] = [
  { id: "CUS-001", name: "Shree Ganesh Electricals", contactName: "Mahesh Patil", type: "retailer", city: "Pune", state: "Maharashtra", preferredLanguage: "mr-IN" },
  { id: "CUS-002", name: "Bhosale Electrical Works", contactName: "Sachin Bhosale", type: "contractor", city: "Pune", state: "Maharashtra", preferredLanguage: "mr-IN" },
  { id: "CUS-003", name: "Sai Hardware Mart", contactName: "Ramesh Gupta", type: "retailer", city: "Pimpri-Chinchwad", state: "Maharashtra", preferredLanguage: "hi-IN" },
  { id: "CUS-004", name: "Godavari Power Solutions", contactName: "Kiran Wagh", type: "contractor", city: "Nashik", state: "Maharashtra", preferredLanguage: "mr-IN" },
  { id: "CUS-005", name: "Nilgiri Constructions", contactName: "Nitin More", type: "builder", city: "Pune", state: "Maharashtra", preferredLanguage: "mr-IN" },
  { id: "CUS-006", name: "Mehta Lighting House", contactName: "Hitesh Mehta", type: "retailer", city: "Mumbai", state: "Maharashtra", preferredLanguage: "hi-IN" },
  { id: "CUS-007", name: "Krishna Agro Engineering", contactName: "Prakash Shinde", type: "contractor", city: "Satara", state: "Maharashtra", preferredLanguage: "mr-IN" },
  { id: "CUS-008", name: "Shivneri Homes", contactName: "Farhan Qureshi", type: "builder", city: "Pune", state: "Maharashtra", preferredLanguage: "hi-IN" },
  { id: "CUS-009", name: "Vidya Niketan School", contactName: "Suresh Chavan", type: "institution", city: "Kolhapur", state: "Maharashtra", preferredLanguage: "en-IN" },
  { id: "CUS-010", name: "Nagpur Electric Point", contactName: "Anil Thakre", type: "retailer", city: "Nagpur", state: "Maharashtra", preferredLanguage: "mr-IN" },
];
