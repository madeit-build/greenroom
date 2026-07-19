// No Radix or shadcn upstream equivalent for a stepper input — hand-rolled
// around `Input` the same way `Avatar` was hand-rolled for this kit.
import * as React from "react";
import { IconMinus, IconPlus } from "@tabler/icons-react";
import { cn } from "@/lib/cn";
import { Input } from "./input";

export interface NumberInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
}

const NumberInput = React.forwardRef<HTMLInputElement, NumberInputProps>(
  ({ className, value, onChange, min, max, step = 1, disabled, ...props }, ref) => {
    function clamp(next: number): number {
      let clamped = next;
      if (typeof min === "number") clamped = Math.max(min, clamped);
      if (typeof max === "number") clamped = Math.min(max, clamped);
      return clamped;
    }

    function handleChange(event: React.ChangeEvent<HTMLInputElement>): void {
      const parsed = Number(event.currentTarget.value);
      onChange(Number.isFinite(parsed) ? parsed : 0);
    }

    function nudge(direction: 1 | -1): void {
      onChange(clamp(value + direction * step));
    }

    return (
      <div className={cn("flex items-stretch", className)}>
        <Input
          ref={ref}
          type="number"
          className="border-r-0"
          value={Number.isNaN(value) ? "" : value}
          onChange={handleChange}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          {...props}
        />
        <div className="flex flex-col border border-input">
          <button
            type="button"
            aria-label="Increment"
            disabled={disabled}
            className={cn(
              "flex flex-1 items-center justify-center px-1.5 text-muted-foreground transition-colors",
              "hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
            )}
            onClick={() => nudge(1)}
          >
            <IconPlus size={12} stroke={2} />
          </button>
          <button
            type="button"
            aria-label="Decrement"
            disabled={disabled}
            className={cn(
              "flex flex-1 items-center justify-center border-t border-input px-1.5 text-muted-foreground",
              "transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
            )}
            onClick={() => nudge(-1)}
          >
            <IconMinus size={12} stroke={2} />
          </button>
        </div>
      </div>
    );
  },
);
NumberInput.displayName = "NumberInput";

export { NumberInput };
