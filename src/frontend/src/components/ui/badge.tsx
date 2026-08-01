import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

// This is the exact spot Mantine fights the brand: its Badge hardcodes
// `border-radius: 1000px` in its own stylesheet, so the Mantine theme's
// `defaultRadius: 0` has to be overridden per-instance. Tailwind has no such
// built-in opinion — the badge just inherits `--radius: 0` like everything
// else, so there is nothing to fight.
const badgeVariants = cva(
  "inline-flex items-center gap-1 border px-2 py-0.5 text-xs font-semibold leading-none transition-colors",
  {
    variants: {
      variant: {
        filled: "border-transparent bg-primary text-primary-foreground",
        outline: "border-border text-foreground",
        light: "border-transparent bg-muted text-muted-foreground",
      },
    },
    defaultVariants: { variant: "outline" },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
