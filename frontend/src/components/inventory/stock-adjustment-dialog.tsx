"use client";

import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { CircleAlert, CircleCheck, SlidersHorizontal, X } from "lucide-react";

import { useAdjustedProducts, useStockAdjustments } from "@/components/inventory/stock-adjustments";
import { StockStatusBadge } from "@/components/inventory/stock-status-badge";
import { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
import { IconButton } from "@/components/shared/icon-button";
import { SimulatedTag } from "@/components/shared/simulated-tag";
import { Button } from "@/components/ui/button";
import type { ProductId } from "@/lib/domain/common";
import {
  ADJUSTMENT_TYPE_LABELS,
  ADJUSTMENT_TYPES,
  type AdjustmentErrors,
  type AdjustmentField,
  type AdjustmentPreview,
  type AdjustmentType,
  describeAdjustmentQuantity,
  getStockStatus,
  MAX_ADJUSTMENT_QUANTITY,
  MAX_ADJUSTMENT_REASON_LENGTH,
  normalizeReason,
  type Product,
  STOCK_STATUS_LABELS,
  type StockAdjustment,
  validateStockAdjustment,
} from "@/lib/domain/inventory";
import { formatQuantity } from "@/lib/format";
import { cn } from "@/lib/utils";

// Milestone 5 exported these from here; they now live in shared modules used by every dialog.
export { DIALOG_BACKDROP, DIALOG_POPUP } from "@/components/shared/dialog-surface";
export { SimulatedTag } from "@/components/shared/simulated-tag";

export type AdjustDialogHandle = Dialog.Handle<ProductId>;

/** One handle per page: every Adjust button on the page opens the same dialog for its product. */
export function useAdjustDialogHandle(): AdjustDialogHandle {
  return useState(() => Dialog.createHandle<ProductId>())[0];
}

/** Opens the adjustment dialog for `product`. Focus returns here when the dialog closes. */
export function AdjustStockTrigger({
  handle,
  product,
  compact = false,
  className,
}: {
  handle: AdjustDialogHandle;
  product: Pick<Product, "id" | "name">;
  /** Short "Adjust" label for table rows; the accessible name still names the product. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <Dialog.Trigger
      handle={handle}
      payload={product.id}
      data-adjust={product.id}
      render={<Button variant={compact ? "outline" : "default"} size={compact ? "sm" : "lg"} className={className} />}
    >
      <SlidersHorizontal aria-hidden="true" />
      {compact ? "Adjust" : "Adjust stock"}
      <span className="sr-only">{compact ? ` stock for ${product.name}` : ` for ${product.name}`}</span>
    </Dialog.Trigger>
  );
}

/**
 * The simulated stock-adjustment dialog: details → review → recorded. `products` are the sample
 * records the page shows; the dialog applies the session ledger itself, so it always validates
 * against current stock.
 */
export function StockAdjustmentDialog({
  handle,
  products,
  fallbackFocus,
}: {
  handle: AdjustDialogHandle;
  products: readonly Product[];
  /** Where focus goes on close if the product's Adjust button is gone (e.g. filtered out). */
  fallbackFocus?: RefObject<HTMLElement | null>;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root handle={handle}>
      {({ payload }) => (
        <Dialog.Portal>
          <Dialog.Backdrop className={DIALOG_BACKDROP} />
          <Dialog.Popup
            ref={popupRef}
            className={DIALOG_POPUP}
            data-adjustment-dialog=""
            // Start on the first field rather than the Close button.
            initialFocus={() => popupRef.current?.querySelector<HTMLElement>('input[type="radio"]') ?? true}
            // Back to the Adjust button that opened it: the visible one (the table and the cards
            // each have one, and pages kept hidden by <Activity> have more).
            finalFocus={() => visibleTrigger(payload) ?? fallbackFocus?.current ?? true}
          >
            {payload !== undefined && (
              <AdjustmentFlow key={payload} productId={payload} products={products} onClose={() => handle.close()} />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}

function visibleTrigger(productId: ProductId | undefined): HTMLElement | null {
  if (!productId) return null;
  const triggers = document.querySelectorAll<HTMLElement>(`[data-adjust="${productId}"]`);
  return [...triggers].find((el) => el.getClientRects().length > 0) ?? null;
}

type Draft = { type: AdjustmentType | null; quantity: string; reason: string };
type Step = { kind: "edit" } | { kind: "review"; preview: AdjustmentPreview } | { kind: "done"; adjustment: StockAdjustment };

const FIELD_ORDER: readonly Exclude<AdjustmentField, "product">[] = ["type", "quantity", "reason"];

function AdjustmentFlow({ productId, products, onClose }: { productId: ProductId; products: readonly Product[]; onClose: () => void }) {
  const { record } = useStockAdjustments();
  const current = useAdjustedProducts(products);
  const product = current.find((p) => p.id === productId) ?? null;

  const [draft, setDraft] = useState<Draft>({ type: null, quantity: "", reason: "" });
  const [errors, setErrors] = useState<AdjustmentErrors>({});
  const [step, setStep] = useState<Step>({ kind: "edit" });

  const headingRef = useRef<HTMLHeadingElement>(null);
  const typeRef = useRef<HTMLInputElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  /** Field to focus once the next render has attached its error text. */
  const pendingFocus = useRef<Exclude<AdjustmentField, "product"> | null>(null);

  useEffect(() => {
    if (step.kind !== "edit") headingRef.current?.focus();
  }, [step.kind]);

  useEffect(() => {
    const field = pendingFocus.current;
    if (!field) return;
    pendingFocus.current = null;
    ({ type: typeRef, quantity: quantityRef, reason: reasonRef })[field].current?.focus();
  });

  const showErrors = (next: AdjustmentErrors) => {
    pendingFocus.current = FIELD_ORDER.find((field) => next[field]) ?? null;
    setErrors(next);
  };

  if (!product) {
    return (
      <>
        <DialogHeading />
        <p role="alert" className="mt-4 text-sm">
          This product is not in the sample catalogue, so it cannot be adjusted.
        </p>
        <div className="mt-6 flex justify-end">
          <Button onClick={onClose}>Close</Button>
        </div>
      </>
    );
  }

  const review = () => {
    const result = validateStockAdjustment(current, { productId, ...draft });
    if (!result.ok) return showErrors(result.errors);
    setErrors({});
    setStep({ kind: "review", preview: result.preview });
  };

  const confirm = () => {
    // Re-validated against the latest ledger at the moment of recording.
    const result = record(products, { productId, ...draft });
    if (result.ok) return setStep({ kind: "done", adjustment: result.adjustment });
    setStep({ kind: "edit" });
    showErrors(result.errors);
  };

  return (
    <>
      <DialogHeading product={product} />
      {step.kind === "edit" && (
        <AdjustmentEditStep
          product={product}
          draft={draft}
          errors={errors}
          onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
          onSubmit={review}
          onCancel={onClose}
          refs={{ type: typeRef, quantity: quantityRef, reason: reasonRef }}
        />
      )}
      {step.kind === "review" && (
        <AdjustmentReviewStep
          preview={step.preview}
          headingRef={headingRef}
          onBack={() => {
            pendingFocus.current = "quantity";
            setStep({ kind: "edit" });
          }}
          onConfirm={confirm}
        />
      )}
      {step.kind === "done" && (
        <AdjustmentDoneStep product={product} adjustment={step.adjustment} headingRef={headingRef} onDone={onClose} />
      )}
    </>
  );
}

/** Title, product and current stock: the context every step shares. */
function DialogHeading({ product }: { product?: Product }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Dialog.Title className="font-heading text-lg font-semibold tracking-tight">Adjust stock</Dialog.Title>
          <SimulatedTag />
        </div>
        {product && (
          <Dialog.Description className="mt-0.5 text-sm text-pretty text-muted-foreground">
            {product.name} · <span className="font-mono">{product.sku}</span>
          </Dialog.Description>
        )}
      </div>
      <Dialog.Close render={<IconButton label="Close" icon={X} className="-mt-1 -mr-1 shrink-0" />} />
    </div>
  );
}

const TYPE_HINTS: Record<AdjustmentType, string> = {
  received: "Add units that arrived, such as a supplier delivery.",
  issued: "Remove units that left stock, such as a sale or a dispatch.",
  correction: "Set stock to the quantity counted on the shelf.",
};

function quantityLabel(type: AdjustmentType | null): string {
  if (type === "received") return "Quantity received";
  if (type === "issued") return "Quantity issued";
  if (type === "correction") return "Counted quantity";
  return "Quantity";
}

function quantityHint(type: AdjustmentType | null, product: Product): string {
  const unit = product.unit;
  if (type === "issued") {
    return product.availableQty === 0
      ? "Nothing can be issued: this product is out of stock."
      : `Whole ${unit} to remove, up to the ${formatQuantity(product.availableQty)} in stock.`;
  }
  if (type === "correction") return `The total you counted, in whole ${unit}. Replaces the current figure.`;
  if (type === "received") return `Whole ${unit} to add, up to ${formatQuantity(MAX_ADJUSTMENT_QUANTITY)}.`;
  return `Whole ${unit}, up to ${formatQuantity(MAX_ADJUSTMENT_QUANTITY)}. Choose an adjustment type first.`;
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className="mt-1.5 flex items-start gap-1.5 text-sm font-medium text-destructive">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        <span className="sr-only">Error: </span>
        {children}
      </span>
    </p>
  );
}

const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

const inputClass =
  "w-full rounded-lg border border-input bg-card px-2.5 text-sm text-foreground shadow-xs aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/15";

/** Step 1: type, quantity and reason. Presentational: state and validation live in the flow. */
export function AdjustmentEditStep({
  product,
  draft,
  errors,
  onChange,
  onSubmit,
  onCancel,
  refs,
}: {
  product: Product;
  draft: Draft;
  errors: AdjustmentErrors;
  onChange: (patch: Partial<Draft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  refs?: {
    type: RefObject<HTMLInputElement | null>;
    quantity: RefObject<HTMLInputElement | null>;
    reason: RefObject<HTMLTextAreaElement | null>;
  };
}) {
  const id = useId();
  const ids = {
    typeError: `${id}-type-error`,
    quantity: `${id}-quantity`,
    quantityHint: `${id}-quantity-hint`,
    quantityError: `${id}-quantity-error`,
    reason: `${id}-reason`,
    reasonHint: `${id}-reason-hint`,
    reasonError: `${id}-reason-error`,
  };
  const reasonLength = normalizeReason(draft.reason).length;

  return (
    <form
      noValidate
      data-step="edit"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="mt-4"
    >
      <CurrentStock product={product} />

      {errors.product && (
        <p role="alert" className="mt-4 text-sm font-medium text-destructive">
          {errors.product.message}
        </p>
      )}

      <fieldset className="mt-5 min-w-0" aria-describedby={errors.type ? ids.typeError : undefined}>
        <legend className="text-sm font-medium">Adjustment type</legend>
        {errors.type && <FieldError id={ids.typeError}>{errors.type.message}</FieldError>}
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
          {ADJUSTMENT_TYPES.map((type, index) => (
            <label
              key={type}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 rounded-lg border bg-card p-3 transition-colors duration-150 hover:bg-muted/50",
                "has-checked:border-primary has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                errors.type && "border-destructive",
              )}
            >
              <input
                ref={index === 0 ? refs?.type : undefined}
                type="radio"
                name={`${id}-type`}
                value={type}
                checked={draft.type === type}
                onChange={() => onChange({ type })}
                aria-describedby={`${id}-type-${type}-hint`}
                className="mt-0.5 size-4 shrink-0 accent-primary outline-none"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{ADJUSTMENT_TYPE_LABELS[type]}</span>
                <span id={`${id}-type-${type}-hint`} className="mt-0.5 block text-xs text-muted-foreground">
                  {TYPE_HINTS[type]}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-5">
        <label htmlFor={ids.quantity} className="text-sm font-medium">
          {quantityLabel(draft.type)}
        </label>
        <p id={ids.quantityHint} className="mt-0.5 text-xs text-muted-foreground">
          {quantityHint(draft.type, product)}
        </p>
        {errors.quantity && <FieldError id={ids.quantityError}>{errors.quantity.message}</FieldError>}
        <div className="mt-2 flex items-center gap-2">
          <input
            ref={refs?.quantity}
            id={ids.quantity}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={draft.quantity}
            onChange={(event) => onChange({ quantity: event.target.value })}
            aria-invalid={errors.quantity ? true : undefined}
            aria-describedby={describedBy(ids.quantityHint, errors.quantity && ids.quantityError)}
            className={cn(inputClass, "h-9 w-36 tabular-nums")}
          />
          <span aria-hidden="true" className="text-sm text-muted-foreground">
            {product.unit}
          </span>
        </div>
      </div>

      <div className="mt-5">
        <label htmlFor={ids.reason} className="text-sm font-medium">
          Reason
        </label>
        <p id={ids.reasonHint} className="mt-0.5 text-xs text-muted-foreground">
          Required. For example a supplier invoice, a customer order or a stock-count reference. Up to{" "}
          {MAX_ADJUSTMENT_REASON_LENGTH} characters.
        </p>
        {errors.reason && <FieldError id={ids.reasonError}>{errors.reason.message}</FieldError>}
        <textarea
          ref={refs?.reason}
          id={ids.reason}
          rows={3}
          value={draft.reason}
          onChange={(event) => onChange({ reason: event.target.value })}
          aria-invalid={errors.reason ? true : undefined}
          aria-describedby={describedBy(ids.reasonHint, errors.reason && ids.reasonError)}
          className={cn(inputClass, "mt-2 block min-h-20 resize-y py-2")}
        />
        <p
          aria-hidden="true"
          className={cn(
            "mt-1 text-right text-xs tabular-nums",
            reasonLength > MAX_ADJUSTMENT_REASON_LENGTH ? "font-medium text-destructive" : "text-muted-foreground",
          )}
        >
          {reasonLength}/{MAX_ADJUSTMENT_REASON_LENGTH}
        </p>
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        Simulated: you will review the change before anything is recorded, and it applies only in this browser tab.
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" size="lg" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="lg">
          Review adjustment
        </Button>
      </div>
    </form>
  );
}

function CurrentStock({ product }: { product: Product }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border bg-background/60 px-3 py-2.5 text-sm sm:grid-cols-3">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Current stock</dt>
        <dd className="font-semibold tabular-nums">
          {formatQuantity(product.availableQty)} {product.unit}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">Reorder level</dt>
        <dd className="tabular-nums">
          {formatQuantity(product.reorderLevel)} {product.unit}
        </dd>
      </div>
      <div className="col-span-2 min-w-0 sm:col-span-1">
        <dt className="text-xs text-muted-foreground">Status</dt>
        <dd className="mt-0.5">
          <StockStatusBadge status={getStockStatus(product)} />
        </dd>
      </div>
    </dl>
  );
}

/** The honesty statement shown before confirming. */
export function SimulationNote() {
  return (
    <p data-simulation-note="" className="rounded-lg border border-dashed border-input bg-background/60 px-3 py-2.5 text-sm text-pretty text-muted-foreground">
      <span className="font-medium text-foreground">This is a simulated adjustment.</span> It changes the sample figures in
      this browser tab only. No warehouse record or stock transaction is created, and reloading the page or opening a new
      tab clears it.
    </p>
  );
}

/** "→" on screen, "to" for assistive technology, with real spaces so copied text reads naturally. */
const Arrow = () => (
  <>
    {" "}
    <span aria-hidden="true" className="text-muted-foreground">
      →
    </span>
    <span className="sr-only">to</span>{" "}
  </>
);

/** Step 2: what will change. Nothing is recorded until Confirm. */
export function AdjustmentReviewStep({
  preview,
  headingRef,
  onBack,
  onConfirm,
}: {
  preview: AdjustmentPreview;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { product, type, quantity, reason, previousQty, resultingQty, statusBefore, statusAfter } = preview;
  const unit = product.unit;
  return (
    <div data-step="review" className="mt-4">
      <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
        Review the simulated adjustment
      </h3>
      <dl className="mt-3 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">
        <dt className="text-muted-foreground">Adjustment</dt>
        <dd className="font-medium">{ADJUSTMENT_TYPE_LABELS[type]}</dd>
        <dt className="text-muted-foreground">Quantity</dt>
        <dd className="tabular-nums">
          {type === "correction" ? `Counted ${formatQuantity(quantity)}` : describeAdjustmentQuantity({ type, quantity })} {unit}
        </dd>
        <dt className="text-muted-foreground">Stock</dt>
        <dd data-review-stock="" className="tabular-nums">
          {formatQuantity(previousQty)} {unit}
          <Arrow />
          <span className="font-semibold">
            {formatQuantity(resultingQty)} {unit}
          </span>
        </dd>
        <dt className="text-muted-foreground">Status</dt>
        <dd data-review-status="" className="flex flex-wrap items-center gap-1">
          {statusBefore === statusAfter ? (
            <>
              <StockStatusBadge status={statusAfter} />
              <span className="text-muted-foreground">(unchanged)</span>
            </>
          ) : (
            <>
              <StockStatusBadge status={statusBefore} />
              <Arrow />
              <StockStatusBadge status={statusAfter} />
            </>
          )}
        </dd>
        <dt className="text-muted-foreground">Reorder level</dt>
        <dd className="tabular-nums">
          {formatQuantity(product.reorderLevel)} {unit}
        </dd>
        <dt className="text-muted-foreground">Reason</dt>
        <dd className="break-words">{reason}</dd>
      </dl>
      <div className="mt-4">
        <SimulationNote />
      </div>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" size="lg" onClick={onBack}>
          Back to edit
        </Button>
        <Button size="lg" onClick={onConfirm}>
          Confirm simulated adjustment
        </Button>
      </div>
    </div>
  );
}

/** Step 3: confirmation of what was recorded, in this tab only. */
export function AdjustmentDoneStep({
  product,
  adjustment,
  headingRef,
  onDone,
}: {
  product: Pick<Product, "name" | "unit" | "reorderLevel">;
  adjustment: StockAdjustment;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  const status = getStockStatus({ availableQty: adjustment.resultingQty, reorderLevel: product.reorderLevel });
  return (
    <div data-step="done" className="mt-4">
      <div role="status" className="rounded-lg border bg-background/60 p-4">
        <div className="flex items-center gap-2">
          <CircleCheck aria-hidden="true" className="size-5 shrink-0 text-success" />
          <h3 ref={headingRef} tabIndex={-1} className="font-heading text-base font-semibold outline-none">
            Simulated adjustment recorded
          </h3>
        </div>
        <p className="mt-2 text-sm text-pretty">
          {product.name} now shows{" "}
          <span className="font-semibold tabular-nums">
            {formatQuantity(adjustment.resultingQty)} {product.unit}
          </span>{" "}
          ({STOCK_STATUS_LABELS[status].toLowerCase()}) in this tab. It is entry #{adjustment.sequence} in this tab&apos;s simulated session
          activity.
        </p>
        <p className="mt-2 text-sm text-pretty text-muted-foreground">
          No warehouse record or stock transaction was created. Reloading the page or opening a new tab clears it.
        </p>
      </div>
      <div className="mt-5 flex justify-end">
        <Button size="lg" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
