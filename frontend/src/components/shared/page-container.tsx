import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/** Standard page width, gutters and vertical rhythm for app pages. */
export function PageContainer({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-page flex-col gap-6 px-4 py-6 sm:px-6 lg:gap-8 lg:px-8 lg:py-8",
        className,
      )}
      {...props}
    />
  );
}
