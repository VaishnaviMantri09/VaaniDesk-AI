import { BrandMark } from "@/components/layout/brand-logo";
import { siteConfig } from "@/lib/site";

/** Footer for the public marketing pages. */
export function SiteFooter() {
  return (
    <footer className="border-t">
      <div className="mx-auto flex w-full max-w-page flex-col gap-3 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
        <p className="flex items-center gap-2 font-medium text-foreground">
          <BrandMark className="size-5" />
          {siteConfig.name}
        </p>
        <p>{siteConfig.tagline}</p>
      </div>
    </footer>
  );
}
