import "server-only";

import type { Product } from "@/lib/domain/inventory";

/*
 * FICTIONAL SAMPLE DATA. Generic, brand-free products with invented SKUs.
 *
 * Designed stock picture at SAMPLE_NOW (locked by tests):
 *   out of stock (2): PRD-001 copper wire 1.5 sq mm, PRD-010 MCB 32 A
 *   low (4):          PRD-003, PRD-006, PRD-011 (exactly at its reorder level), PRD-014
 *   in stock (18):    everything else
 */

export const products: Product[] = [
  // Wires & cables
  { id: "PRD-001", sku: "WC-CU15-90", name: "Copper wire 1.5 sq mm FR, 90 m coil", category: "wires-cables", unit: "coil", availableQty: 0, reorderLevel: 40, updatedAt: "2026-11-28T17:40:00+05:30" },
  { id: "PRD-002", sku: "WC-CU25-90", name: "Copper wire 2.5 sq mm FR, 90 m coil", category: "wires-cables", unit: "coil", availableQty: 64, reorderLevel: 40, updatedAt: "2026-11-30T15:20:00+05:30" },
  { id: "PRD-003", sku: "WC-CU40-90", name: "Copper wire 4 sq mm FR, 90 m coil", category: "wires-cables", unit: "coil", availableQty: 18, reorderLevel: 20, updatedAt: "2026-11-30T16:05:00+05:30" },
  { id: "PRD-004", sku: "WC-CAT6-305", name: "CAT6 LAN cable, 305 m box", category: "wires-cables", unit: "box", availableQty: 22, reorderLevel: 10, updatedAt: "2026-12-01T08:50:00+05:30" },

  // Lighting
  { id: "PRD-005", sku: "LT-BLB-09", name: "LED bulb 9 W, cool daylight", category: "lighting", unit: "pcs", availableQty: 1450, reorderLevel: 500, updatedAt: "2026-12-01T06:20:00+05:30" },
  { id: "PRD-006", sku: "LT-BTN-20", name: "LED batten 20 W, 4 ft", category: "lighting", unit: "pcs", availableQty: 120, reorderLevel: 150, updatedAt: "2026-12-01T10:40:00+05:30" },
  { id: "PRD-007", sku: "LT-PNL-15", name: "LED panel light 15 W, round", category: "lighting", unit: "pcs", availableQty: 340, reorderLevel: 100, updatedAt: "2026-12-01T09:55:00+05:30" },
  { id: "PRD-008", sku: "LT-FLD-50", name: "LED flood light 50 W", category: "lighting", unit: "pcs", availableQty: 46, reorderLevel: 30, updatedAt: "2026-12-01T06:20:00+05:30" },

  // Switchgear
  { id: "PRD-009", sku: "SG-MCB-16", name: "MCB 16 A, single pole", category: "switchgear", unit: "pcs", availableQty: 380, reorderLevel: 200, updatedAt: "2026-12-01T08:45:00+05:30" },
  { id: "PRD-010", sku: "SG-MCB-32D", name: "MCB 32 A, double pole", category: "switchgear", unit: "pcs", availableQty: 0, reorderLevel: 60, updatedAt: "2026-11-27T12:15:00+05:30" },
  { id: "PRD-011", sku: "SG-RCCB-40", name: "RCCB 40 A, 30 mA, double pole", category: "switchgear", unit: "pcs", availableQty: 35, reorderLevel: 35, updatedAt: "2026-11-30T17:45:00+05:30" },
  { id: "PRD-012", sku: "SG-DB-08", name: "Distribution board, 8 way", category: "switchgear", unit: "pcs", availableQty: 52, reorderLevel: 20, updatedAt: "2026-11-30T17:45:00+05:30" },

  // Fans
  { id: "PRD-013", sku: "FN-CEL-1200", name: "Ceiling fan 1200 mm, energy efficient", category: "fans", unit: "pcs", availableQty: 84, reorderLevel: 40, updatedAt: "2026-12-01T10:40:00+05:30" },
  { id: "PRD-014", sku: "FN-EXH-150", name: "Exhaust fan 150 mm", category: "fans", unit: "pcs", availableQty: 12, reorderLevel: 25, updatedAt: "2026-12-01T09:45:00+05:30" },
  { id: "PRD-015", sku: "FN-PED-400", name: "Pedestal fan 400 mm", category: "fans", unit: "pcs", availableQty: 30, reorderLevel: 15, updatedAt: "2026-11-28T12:20:00+05:30" },
  { id: "PRD-016", sku: "FN-REG-ST", name: "Fan regulator, step type", category: "fans", unit: "pcs", availableQty: 260, reorderLevel: 100, updatedAt: "2026-11-28T06:30:00+05:30" },

  // Conduits & fittings
  { id: "PRD-017", sku: "CF-PVC-20", name: "PVC conduit pipe 20 mm, 3 m length", category: "conduits-fittings", unit: "pcs", availableQty: 900, reorderLevel: 300, updatedAt: "2026-11-29T10:30:00+05:30" },
  { id: "PRD-018", sku: "CF-PVC-25", name: "PVC conduit pipe 25 mm, 3 m length", category: "conduits-fittings", unit: "pcs", availableQty: 640, reorderLevel: 250, updatedAt: "2026-12-01T08:15:00+05:30" },
  { id: "PRD-019", sku: "CF-JBX-4W", name: "Junction box, 4 way", category: "conduits-fittings", unit: "pcs", availableQty: 410, reorderLevel: 150, updatedAt: "2026-12-01T08:15:00+05:30" },
  { id: "PRD-020", sku: "CF-BND-20", name: "PVC bend 20 mm (pack of 50)", category: "conduits-fittings", unit: "pack", availableQty: 75, reorderLevel: 30, updatedAt: "2026-11-29T10:30:00+05:30" },

  // Tools & fasteners
  { id: "PRD-021", sku: "TF-TAPE-18", name: "PVC insulation tape 18 mm (pack of 10)", category: "tools-fasteners", unit: "pack", availableQty: 220, reorderLevel: 80, updatedAt: "2026-12-01T08:45:00+05:30" },
  { id: "PRD-022", sku: "TF-TIE-200", name: "Cable ties 200 mm (pack of 100)", category: "tools-fasteners", unit: "pack", availableQty: 150, reorderLevel: 60, updatedAt: "2026-12-01T08:50:00+05:30" },
  { id: "PRD-023", sku: "TF-PLUG-6", name: "Wall plugs 6 mm (box of 100)", category: "tools-fasteners", unit: "box", availableQty: 95, reorderLevel: 40, updatedAt: "2026-12-01T09:45:00+05:30" },
  { id: "PRD-024", sku: "TF-SCR-25", name: "Steel screws 25 mm (box of 200)", category: "tools-fasteners", unit: "box", availableQty: 70, reorderLevel: 30, updatedAt: "2026-12-01T09:45:00+05:30" },
];
