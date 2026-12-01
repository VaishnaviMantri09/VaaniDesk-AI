import Image from "next/image";
import Link from "next/link";

import { siteConfig } from "@/lib/site";

export function SiteHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 font-heading font-semibold">
          <Image src="/icons/icon-192.png" alt="" width={28} height={28} />
          {siteConfig.name}
        </Link>
      </div>
    </header>
  );
}
