import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { BrandLogo } from "@/components/layout/brand-logo";
import { buttonVariants } from "@/components/ui/button";
import { appRoutes } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Header for the public marketing pages. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-border/70 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 w-full max-w-page items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link href="/" className="rounded-md">
          <BrandLogo />
        </Link>
        <Link href={appRoutes.dashboard.href} className={cn(buttonVariants(), "h-9 px-3.5")}>
          Open app
          <ArrowRight aria-hidden="true" strokeWidth={1.75} />
        </Link>
      </div>
    </header>
  );
}
