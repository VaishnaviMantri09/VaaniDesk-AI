"""FICTIONAL SAMPLE DATA: the backend's read-only copy of the sample company documents (SOPs).

Source of truth: ``frontend/src/lib/mock/knowledge.ts``. The backend cannot import that
server-only TypeScript module, so it keeps this copy; ``tests/test_knowledge_parity.py`` fails
if the two drift (articles, order, or any text). Change both together.

The policies are invented for the sample business and are illustrative only, not advice.
"""

from app.schemas.knowledge import ArticleSection, KnowledgeArticle

SAMPLE_ARTICLES: tuple[KnowledgeArticle, ...] = (
    KnowledgeArticle(
        id="KB-001",
        title="Dispatch packing and loading checklist",
        category="dispatch",
        summary="Steps the warehouse follows before any order leaves, so the right goods reach the right customer.",
        sections=(
            ArticleSection(
                heading="Before packing",
                points=(
                    "Pick items against the sales order, not memory.",
                    "Count coils, boxes and packs twice and record the count on the packing slip.",
                    "Set aside anything damaged and inform the warehouse lead.",
                ),
            ),
            ArticleSection(
                heading="Loading",
                points=(
                    "Load heavy items (coils, fan cartons) first and fragile lighting last.",
                    "Hand the delivery note to the assigned delivery person.",
                    "Mark the dispatch as in transit only when the vehicle leaves.",
                ),
            ),
        ),
        tags=(
            "packing",
            "loading",
            "warehouse",
        ),
        language="en-IN",
        owner_id="TM-02",
        updated_at="2026-11-20T10:00:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-002",
        title="Handling delayed deliveries",
        category="dispatch",
        summary="What to do when a dispatch will miss, or has missed, its promised delivery time.",
        sections=(
            ArticleSection(
                heading="Communicate early",
                points=(
                    "Inform the customer as soon as a delay is known, in their preferred language.",
                    "Give a realistic new time; do not promise a time the team cannot meet.",
                ),
            ),
            ArticleSection(
                heading="When to escalate",
                points=(
                    "Escalate to the operations manager when a delay exceeds four hours.",
                    "Escalate immediately when a contractor's site work is waiting on the delivery.",
                    "Escalate when the delay is caused by an out-of-stock item.",
                ),
            ),
        ),
        tags=(
            "delay",
            "delivery",
            "escalation",
        ),
        language="en-IN",
        owner_id="TM-02",
        updated_at="2026-11-25T16:30:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-003",
        title="Returns and replacement policy",
        category="returns",
        summary="When goods can be returned or replaced, and who must approve exceptions.",
        sections=(
            ArticleSection(
                heading="Standard returns",
                points=(
                    "Damaged or incorrect goods can be returned within 7 days of delivery with the invoice.",
                    "Replacements are sent with the customer's next delivery where possible.",
                ),
            ),
            ArticleSection(
                heading="Exceptions",
                points=(
                    "Returns outside the 7-day window need supervisor approval.",
                    "Refunds or credit notes above ₹25,000 need the owner's approval.",
                ),
            ),
        ),
        tags=(
            "returns",
            "replacement",
            "approval",
        ),
        language="en-IN",
        owner_id="TM-01",
        updated_at="2026-11-15T11:00:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-004",
        title="Low-stock reorder procedure",
        category="inventory",
        summary="How the warehouse reacts when a product reaches or falls below its reorder level.",
        sections=(
            ArticleSection(
                heading="Reorder triggers",
                points=(
                    "A product at or below its reorder level needs a purchase request the same day.",
                    "Out-of-stock items are reported to the operations manager immediately.",
                ),
            ),
            ArticleSection(
                heading="Open orders",
                points=(
                    "Check scheduled dispatches that include the item and warn the customers affected.",
                    "Do not confirm new orders for an out-of-stock item without a restock date.",
                ),
            ),
        ),
        tags=(
            "stock",
            "reorder",
            "warehouse",
        ),
        language="en-IN",
        owner_id="TM-03",
        updated_at="2026-11-22T09:15:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-005",
        title="Invoices and credit notes",
        category="billing",
        summary="Correcting invoice errors and issuing credit notes.",
        sections=(
            ArticleSection(
                heading="Invoice corrections",
                points=(
                    "Compare the invoice with the signed delivery note before correcting it.",
                    "Issue a corrected invoice the same working day and inform the customer.",
                ),
            ),
            ArticleSection(
                heading="Credit notes",
                points=(
                    "Credit notes need a linked return or invoice correction.",
                    "Credit notes above ₹25,000 need the owner's approval.",
                ),
            ),
        ),
        tags=(
            "invoice",
            "credit-note",
            "billing",
        ),
        language="en-IN",
        owner_id="TM-01",
        updated_at="2026-11-10T14:00:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-006",
        title="Customer complaint escalation matrix",
        category="customer-service",
        summary="Who handles which complaints, and how quickly.",
        sections=(
            ArticleSection(
                heading="Response times",
                points=(
                    "Urgent complaints: acknowledge within 30 minutes and escalate to the operations manager.",
                    "High priority: respond within 2 hours.",
                    "Medium and low priority: respond within one working day.",
                ),
            ),
            ArticleSection(
                heading="Escalation owners",
                points=(
                    "Delivery and stock issues go to the operations manager.",
                    "Refunds, policy exceptions and pricing go to the owner.",
                ),
            ),
        ),
        tags=(
            "complaints",
            "escalation",
            "service-levels",
        ),
        language="en-IN",
        owner_id="TM-02",
        updated_at="2026-11-28T10:30:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-007",
        title="Warehouse electrical safety",
        category="safety",
        summary="Basic safety rules for handling and testing electrical goods in the warehouse.",
        sections=(
            ArticleSection(
                heading="Testing products",
                points=(
                    "Test lights and fans only at the testing bench, never on live store wiring.",
                    "Switch off and unplug before opening any product.",
                ),
            ),
            ArticleSection(
                heading="Handling",
                points=(
                    "Use the trolley for coils and fan cartons; do not carry more than one coil by hand.",
                    "Keep aisles clear and stack boxes no higher than the marked line.",
                ),
            ),
        ),
        tags=(
            "safety",
            "warehouse",
            "handling",
        ),
        language="en-IN",
        owner_id="TM-03",
        updated_at="2026-11-05T12:00:00+05:30",
    ),
    KnowledgeArticle(
        id="KB-008",
        title="Bulk order pricing approvals",
        category="billing",
        summary="How bulk-rate requests are quoted and approved.",
        sections=(
            ArticleSection(
                heading="Quoting",
                points=(
                    "Use the current price list as the starting point for every quote.",
                    "Record the quote and the customer's project name on the ticket.",
                ),
            ),
            ArticleSection(
                heading="Approvals",
                points=(
                    "The operations manager can approve standard bulk rates.",
                    "Any discount beyond the standard bulk rate needs the owner's approval.",
                ),
            ),
        ),
        tags=(
            "pricing",
            "bulk-orders",
            "approval",
        ),
        language="en-IN",
        owner_id="TM-01",
        updated_at="2026-11-18T15:45:00+05:30",
    ),
)
