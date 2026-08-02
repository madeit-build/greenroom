import { useState } from "react";
import { Box, Text, useInput } from "ink";

import type { MessageIntent } from "@greenroom/client";

export interface ComposerField {
  key: string;
  label: string;
  placeholder: string;
  maxLength?: number;
}

export interface ComposerProps {
  fields: ComposerField[];
  intent: MessageIntent;
  busy: boolean;
  error: string | null;
  onSubmit(values: Record<string, string>, intent: MessageIntent): void;
  onCancel(): void;
}

const INTENT_ORDER: MessageIntent[] = ["fyi", "question", "handoff"];
const INTENT_MARKERS: Record<MessageIntent, string> = {
  fyi: "·",
  question: "?",
  handoff: "→",
};
const INTENT_COLORS: Record<MessageIntent, "cyan" | "yellow" | undefined> = {
  fyi: undefined,
  question: "cyan",
  handoff: "yellow",
};

function nextIntent(intent: MessageIntent): MessageIntent {
  const index = INTENT_ORDER.indexOf(intent);
  return INTENT_ORDER[(index + 1) % INTENT_ORDER.length];
}

function emptyValues(fields: ComposerField[]): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field.key, ""]));
}

function allFieldsFilled(fields: ComposerField[], values: Record<string, string>): boolean {
  return fields.every((field) => (values[field.key] ?? "").trim().length > 0);
}

// Ink's useInput reports named keys but not caret position, so real cursor
// movement isn't possible here, only backspace-from-the-end. Each field is
// single-line: Enter never inserts a newline.
function FieldRow({
  field,
  value,
  focused,
}: {
  field: ComposerField;
  value: string;
  focused: boolean;
}) {
  return (
    <Box>
      <Text color={focused ? "cyan" : undefined}>{focused ? "> " : "  "}</Text>
      <Text bold={focused}>
        {field.label}
        {field.maxLength ? ` (${value.length}/${field.maxLength})` : ""}
        {": "}
      </Text>
      {value ? <Text>{value}</Text> : <Text dimColor>{field.placeholder}</Text>}
      {focused ? <Text inverse> </Text> : null}
    </Box>
  );
}

// The composer takes an arbitrary list of fields so a one-field reply and a
// two-field new-thread form are the same component at different arity,
// rather than two components.
export function Composer({ fields, intent: initialIntent, busy, error, onSubmit, onCancel }: ComposerProps) {
  const [values, setValues] = useState<Record<string, string>>(() => emptyValues(fields));
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [intent, setIntent] = useState<MessageIntent>(initialIntent);

  useInput((input, key) => {
    if (fields.length === 0) return;

    if (busy) return;

    if (key.escape) {
      onCancel();
      return;
    }

    if (key.tab) {
      setFocusedIndex((index) => (index + 1) % fields.length);
      return;
    }

    // Ctrl-I and Tab both send byte 0x09 in raw mode, so useInput reports
    // them identically and Ctrl-I can never be bound separately from Tab.
    // Cycling intent uses Ctrl-T instead, which produces a distinct chord.
    if (key.ctrl && input === "t") {
      setIntent((current) => nextIntent(current));
      return;
    }

    if (key.ctrl && input === "s") {
      if (!allFieldsFilled(fields, values)) return;
      onSubmit(values, intent);
      return;
    }

    if (key.backspace || key.delete) {
      const field = fields[focusedIndex];
      setValues((current) => ({ ...current, [field.key]: current[field.key].slice(0, -1) }));
      return;
    }

    if (key.return || key.ctrl || key.meta) return;
    if (!input) return;

    const field = fields[focusedIndex];
    setValues((current) => {
      const next = current[field.key] + input;
      // Clamped rather than rejected outright, so a paste that crosses
      // maxLength keeps everything up to the limit instead of losing the
      // whole keystroke.
      return { ...current, [field.key]: field.maxLength ? next.slice(0, field.maxLength) : next };
    });
  });

  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      {fields.map((field, index) => (
        <FieldRow key={field.key} field={field} value={values[field.key] ?? ""} focused={index === focusedIndex} />
      ))}
      <Box justifyContent="space-between">
        <Text>
          {"intent: "}
          <Text color={INTENT_COLORS[intent]}>
            {INTENT_MARKERS[intent]} {intent}
          </Text>
        </Text>
        {busy ? (
          <Text dimColor>sending…</Text>
        ) : (
          <Text dimColor>Tab next · Ctrl-T intent · Ctrl-S send · Esc cancel</Text>
        )}
      </Box>
      {error ? <Text color="red">{error}</Text> : null}
    </Box>
  );
}
