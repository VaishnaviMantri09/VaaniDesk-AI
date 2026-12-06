import { siteConfig } from "@/lib/site";
import { cn } from "@/lib/utils";

/** VaaniDesk mark: a voice waveform on an electric-blue tile. Decorative; pair it with the name. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      focusable="false"
      className={cn("size-8 shrink-0", className)}
    >
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <g className="fill-primary-foreground">
        <rect x="5.75" y="12.5" width="2.5" height="7" rx="1.25" opacity="0.65" />
        <rect x="10.25" y="9.5" width="2.5" height="13" rx="1.25" opacity="0.85" />
        <rect x="14.75" y="7" width="2.5" height="18" rx="1.25" />
        <rect x="19.25" y="9.5" width="2.5" height="13" rx="1.25" opacity="0.85" />
        <rect x="23.75" y="12.5" width="2.5" height="7" rx="1.25" opacity="0.65" />
      </g>
    </svg>
  );
}

type BrandLogoProps = {
  className?: string;
  markClassName?: string;
  /** Classes for the wordmark, e.g. `sr-only lg:not-sr-only` to hide it on the icon rail. */
  wordmarkClassName?: string;
};

/** Mark + wordmark. The wordmark inherits the surrounding text colour. */
export function BrandLogo({ className, markClassName, wordmarkClassName }: BrandLogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <BrandMark className={markClassName} />
      <span
        className={cn("font-heading text-[15px] font-semibold tracking-tight", wordmarkClassName)}
      >
        {siteConfig.name}
      </span>
    </span>
  );
}
