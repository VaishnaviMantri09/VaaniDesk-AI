import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

type IconButtonProps = Omit<ComponentProps<typeof Button>, "children" | "aria-label"> & {
  /** Accessible name. Required: an icon-only button must always be labelled. */
  label: string;
  icon: LucideIcon;
};

/** Icon-only button. Also usable as a Base UI `render` target (props and ref pass through). */
export function IconButton({
  label,
  icon: Icon,
  variant = "ghost",
  size = "icon",
  ...props
}: IconButtonProps) {
  return (
    <Button variant={variant} size={size} aria-label={label} {...props}>
      <Icon aria-hidden="true" strokeWidth={1.75} />
    </Button>
  );
}
