"""Inventory records and the contract of the read-only ``check_product_stock`` tool.

Field meanings match the frontend ``Product`` type (``frontend/src/lib/domain/inventory.ts``);
names are snake_case here. ``tests/test_inventory_parity.py`` keeps the two in step.
"""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

ProductCategory = Literal[
    "wires-cables",
    "lighting",
    "switchgear",
    "fans",
    "conduits-fittings",
    "tools-fasteners",
    "other",
]
StockUnit = Literal["pcs", "box", "coil", "pack"]
StockStatus = Literal["in-stock", "low", "out-of-stock"]

MAX_STOCK_QUERY_LENGTH = 100
"""Longest query the tool accepts. Product names are under 50 characters."""

MAX_STOCK_CANDIDATES = 5
"""Most candidate products an ambiguous result lists."""


class Product(BaseModel):
    """One product with its stock. Frozen: stock changes are saved as separate records and applied
    on top (``field_updates.current_products``)."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    id: str = Field(pattern=r"^PRD-[A-Za-z0-9-]+$")
    sku: str = Field(min_length=1)
    name: str = Field(min_length=1)
    category: ProductCategory
    unit: StockUnit
    available_qty: int = Field(ge=0, description="Units available to sell, in `unit`.")
    reorder_level: int = Field(ge=0, description="At or below this quantity, reorder.")
    updated_at: AwareDatetime


MAX_PRODUCT_NAME_LENGTH = 120
MAX_SKU_LENGTH = 40
MAX_STOCK_QUANTITY = 1_000_000


class ProductCreateRequest(BaseModel):
    """A product added on the Inventory page. The SKU defaults to the new product ID."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=MAX_PRODUCT_NAME_LENGTH)
    sku: str | None = Field(default=None, max_length=MAX_SKU_LENGTH)
    category: ProductCategory
    unit: StockUnit
    available_qty: int = Field(ge=0, le=MAX_STOCK_QUANTITY)
    reorder_level: int = Field(ge=0, le=MAX_STOCK_QUANTITY)


class ProductRecord(Product):
    """A product saved in the local store, with its opening stock."""

    created_at: AwareDatetime
    source: Literal["web", "assistant"] = "web"


class StockCheckRequest(BaseModel):
    """Arguments of ``check_product_stock``, exactly as a caller (later, Gemini) sends them."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    query: Annotated[
        str,
        Field(
            min_length=1,
            max_length=MAX_STOCK_QUERY_LENGTH,
            description=(
                "The product as the user named it: a name such as 'copper wire 2.5 sq mm', "
                "a SKU such as 'WC-CU25-90', or a product ID such as 'PRD-002'."
            ),
        ),
    ]

    @field_validator("query")
    @classmethod
    def _has_letter_or_digit(cls, value: str) -> str:
        if not any(char.isalnum() for char in value):
            raise ValueError("must contain at least one letter or digit")
        return value


class StockLevel(BaseModel):
    """A product's verified stock figures from the sample data."""

    id: str
    sku: str
    name: str
    category: ProductCategory
    unit: StockUnit
    available_qty: int
    reorder_level: int
    stock_status: StockStatus
    updated_at: AwareDatetime


class ProductCandidate(BaseModel):
    """Enough to tell similar products apart. Deliberately carries no stock figures."""

    id: str
    sku: str
    name: str


class StockCheckFound(BaseModel):
    outcome: Literal["found"] = "found"
    source: Literal["inventory"] = "inventory"
    product: StockLevel


class StockCheckAmbiguous(BaseModel):
    outcome: Literal["ambiguous"] = "ambiguous"
    source: Literal["inventory"] = "inventory"
    query: str
    total_matches: int
    matches: list[ProductCandidate] = Field(max_length=MAX_STOCK_CANDIDATES)


class StockCheckNotFound(BaseModel):
    outcome: Literal["not_found"] = "not_found"
    source: Literal["inventory"] = "inventory"
    query: str


class StockCheckInvalidInput(BaseModel):
    outcome: Literal["invalid_input"] = "invalid_input"
    errors: list[str] = Field(min_length=1)


StockCheckResult = Annotated[
    StockCheckFound | StockCheckAmbiguous | StockCheckNotFound | StockCheckInvalidInput,
    Field(discriminator="outcome"),
]
