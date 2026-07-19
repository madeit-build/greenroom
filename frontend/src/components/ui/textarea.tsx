import * as React from "react";
import { cn } from "@/lib/cn";

// Hand-rolled: the kit's Input covers single-line text, but the composer's
// "details" field needs multiline. Styled to match Input's border/bg/focus
// classes exactly, just swapping the fixed height for a resizable textarea.
const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...props }, ref) => (
    <textarea
      className={cn(
        "flex min-h-[80px] w-full rounded-none border border-input bg-background px-3 py-2 text-sm text-foreground shadow-none " +
          "transition-colors placeholder:text-muted-foreground focus-visible:outline-none " +
          "focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      ref={ref}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

export { Textarea };
