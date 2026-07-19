// Not in shadcn's own catalog for this slice (the task's component list was
// button/badge/input/card/scroll-area/tooltip/collapsible) but both the
// topbar presence cluster and the thread card's author avatar need one.
// A monogram avatar is trivial enough that pulling in @radix-ui/react-avatar
// wasn't worth the extra dependency for a spike — this is a plain styled
// div, hand-rolled the way you would for a one-off in a real shadcn project.
import { cn } from "@/lib/cn";

export interface AvatarProps {
  label: string;
  className?: string;
  title?: string;
}

export function Avatar({ label, className, title }: AvatarProps) {
  return (
    <span
      title={title ?? label}
      className={cn(
        "inline-flex h-6 w-6 shrink-0 items-center justify-center border border-border bg-secondary " +
          "text-[10px] font-semibold text-secondary-foreground",
        className,
      )}
    >
      {label}
    </span>
  );
}
