import "server-only";

import type { KnowledgeArticle } from "@/lib/domain/knowledge";

/*
 * FICTIONAL SAMPLE DATA. Invented standard operating procedures for the sample business.
 * Policies here are illustrative only and are not advice. They are referenced by other records
 * (e.g. the 7-day return window behind TKT-2047 / ESC-0033).
 */

export const knowledgeArticles: KnowledgeArticle[] = [
  {
    id: "KB-001",
    title: "Dispatch packing and loading checklist",
    category: "dispatch",
    summary: "Steps the warehouse follows before any order leaves, so the right goods reach the right customer.",
    sections: [
      {
        heading: "Before packing",
        points: [
          "Pick items against the sales order, not memory.",
          "Count coils, boxes and packs twice and record the count on the packing slip.",
          "Set aside anything damaged and inform the warehouse lead.",
        ],
      },
      {
        heading: "Loading",
        points: [
          "Load heavy items (coils, fan cartons) first and fragile lighting last.",
          "Hand the delivery note to the assigned delivery person.",
          "Mark the dispatch as in transit only when the vehicle leaves.",
        ],
      },
    ],
    tags: ["packing", "loading", "warehouse"],
    language: "en-IN",
    ownerId: "TM-02",
    updatedAt: "2026-11-20T10:00:00+05:30",
  },
  {
    id: "KB-002",
    title: "Handling delayed deliveries",
    category: "dispatch",
    summary: "What to do when a dispatch will miss, or has missed, its promised delivery time.",
    sections: [
      {
        heading: "Communicate early",
        points: [
          "Inform the customer as soon as a delay is known, in their preferred language.",
          "Give a realistic new time; do not promise a time the team cannot meet.",
        ],
      },
      {
        heading: "When to escalate",
        points: [
          "Escalate to the operations manager when a delay exceeds four hours.",
          "Escalate immediately when a contractor's site work is waiting on the delivery.",
          "Escalate when the delay is caused by an out-of-stock item.",
        ],
      },
    ],
    tags: ["delay", "delivery", "escalation"],
    language: "en-IN",
    ownerId: "TM-02",
    updatedAt: "2026-11-25T16:30:00+05:30",
  },
  {
    id: "KB-003",
    title: "Returns and replacement policy",
    category: "returns",
    summary: "When goods can be returned or replaced, and who must approve exceptions.",
    sections: [
      {
        heading: "Standard returns",
        points: [
          "Damaged or incorrect goods can be returned within 7 days of delivery with the invoice.",
          "Replacements are sent with the customer's next delivery where possible.",
        ],
      },
      {
        heading: "Exceptions",
        points: [
          "Returns outside the 7-day window need supervisor approval.",
          "Refunds or credit notes above ₹25,000 need the owner's approval.",
        ],
      },
    ],
    tags: ["returns", "replacement", "approval"],
    language: "en-IN",
    ownerId: "TM-01",
    updatedAt: "2026-11-15T11:00:00+05:30",
  },
  {
    id: "KB-004",
    title: "Low-stock reorder procedure",
    category: "inventory",
    summary: "How the warehouse reacts when a product reaches or falls below its reorder level.",
    sections: [
      {
        heading: "Reorder triggers",
        points: [
          "A product at or below its reorder level needs a purchase request the same day.",
          "Out-of-stock items are reported to the operations manager immediately.",
        ],
      },
      {
        heading: "Open orders",
        points: [
          "Check scheduled dispatches that include the item and warn the customers affected.",
          "Do not confirm new orders for an out-of-stock item without a restock date.",
        ],
      },
    ],
    tags: ["stock", "reorder", "warehouse"],
    language: "en-IN",
    ownerId: "TM-03",
    updatedAt: "2026-11-22T09:15:00+05:30",
  },
  {
    id: "KB-005",
    title: "Invoices and credit notes",
    category: "billing",
    summary: "Correcting invoice errors and issuing credit notes.",
    sections: [
      {
        heading: "Invoice corrections",
        points: [
          "Compare the invoice with the signed delivery note before correcting it.",
          "Issue a corrected invoice the same working day and inform the customer.",
        ],
      },
      {
        heading: "Credit notes",
        points: [
          "Credit notes need a linked return or invoice correction.",
          "Credit notes above ₹25,000 need the owner's approval.",
        ],
      },
    ],
    tags: ["invoice", "credit-note", "billing"],
    language: "en-IN",
    ownerId: "TM-01",
    updatedAt: "2026-11-10T14:00:00+05:30",
  },
  {
    id: "KB-006",
    title: "Customer complaint escalation matrix",
    category: "customer-service",
    summary: "Who handles which complaints, and how quickly.",
    sections: [
      {
        heading: "Response times",
        points: [
          "Urgent complaints: acknowledge within 30 minutes and escalate to the operations manager.",
          "High priority: respond within 2 hours.",
          "Medium and low priority: respond within one working day.",
        ],
      },
      {
        heading: "Escalation owners",
        points: [
          "Delivery and stock issues go to the operations manager.",
          "Refunds, policy exceptions and pricing go to the owner.",
        ],
      },
    ],
    tags: ["complaints", "escalation", "service-levels"],
    language: "en-IN",
    ownerId: "TM-02",
    updatedAt: "2026-11-28T10:30:00+05:30",
  },
  {
    id: "KB-007",
    title: "Warehouse electrical safety",
    category: "safety",
    summary: "Basic safety rules for handling and testing electrical goods in the warehouse.",
    sections: [
      {
        heading: "Testing products",
        points: [
          "Test lights and fans only at the testing bench, never on live store wiring.",
          "Switch off and unplug before opening any product.",
        ],
      },
      {
        heading: "Handling",
        points: [
          "Use the trolley for coils and fan cartons; do not carry more than one coil by hand.",
          "Keep aisles clear and stack boxes no higher than the marked line.",
        ],
      },
    ],
    tags: ["safety", "warehouse", "handling"],
    language: "en-IN",
    ownerId: "TM-03",
    updatedAt: "2026-11-05T12:00:00+05:30",
  },
  {
    id: "KB-008",
    title: "Bulk order pricing approvals",
    category: "billing",
    summary: "How bulk-rate requests are quoted and approved.",
    sections: [
      {
        heading: "Quoting",
        points: [
          "Use the current price list as the starting point for every quote.",
          "Record the quote and the customer's project name on the ticket.",
        ],
      },
      {
        heading: "Approvals",
        points: [
          "The operations manager can approve standard bulk rates.",
          "Any discount beyond the standard bulk rate needs the owner's approval.",
        ],
      },
    ],
    tags: ["pricing", "bulk-orders", "approval"],
    language: "en-IN",
    ownerId: "TM-01",
    updatedAt: "2026-11-18T15:45:00+05:30",
  },
];
