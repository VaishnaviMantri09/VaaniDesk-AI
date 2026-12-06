import Link from "next/link";

import { BrandMark } from "@/components/layout/brand-logo";
import { buttonVariants } from "@/components/ui/button";
import { appRoutes } from "@/lib/navigation";
import { cn } from "@/lib/utils";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-16">
      <div className="max-w-sm text-center">
        <BrandMark className="mx-auto size-10" />
        <p className="mt-8 font-mono text-sm font-medium text-primary">404</p>
        <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you are looking for does not exist or has moved.
        </p>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href={appRoutes.dashboard.href} className={cn(buttonVariants(), "h-9 px-3.5")}>
            Go to dashboard
          </Link>
          <Link href="/" className={cn(buttonVariants({ variant: "outline" }), "h-9 px-3.5")}>
            Back to home
          </Link>
        </div>
      </div>
    </main>
  );
}
