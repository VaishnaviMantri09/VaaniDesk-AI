import type { ReactNode } from "react";
import Link from "next/link";

/** One related record in a list: the whole row is the link. */
export function RelatedLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="block rounded-lg px-2 py-3 transition-colors duration-150 hover:bg-muted/60">
      {children}
    </Link>
  );
}
