import { useState } from "react";
import { Box, Text, useInput } from "ink";

import type { MessageIntent } from "@greenroom/client";

export interface ComposerField {
  key: string;
  label: string;
  placeholder: string;
  // A general field property, not a per-field special case -- any field can
  // declare one (or none). Fix round 1's own reason for existing: a value
  // that would 422 against a server-side length cap must never be typeable
  // in the first place, not merely reported after Ctrl-S. Enforced by
  // clamping on every keystroke (see the typing handler below), which is
  // what makes it a hard guarantee rather than a best-effort check --
  // `values[field.key].length` can never exceed this even mid-batch.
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

// The same three markers Feed.tsx uses for the same three MessageIntent
// values (agent_collab/models.py:47-53) -- the indicator shown while
// composing has to agree with what the feed will render for the message the
// instant it lands, or cycling intent here would show one symbol while a
// human types and a different one the moment their own message appears
// above it.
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

// Every field is required, not just the last one. The brief's own assertion
// ("^s with the last field empty does not submit") is the one-field case of
// this: with a single field, "the last field" and "every field" are the same
// field. Task 14 passes a topic and a body for a new thread -- an empty
// topic has to block submission exactly as much as an empty body does, so
// generalizing "last" to "every" is what makes this rule still correct once
// a second field shows up, instead of needing to change on the very next task.
function allFieldsFilled(fields: ComposerField[], values: Record<string, string>): boolean {
  return fields.every((field) => (values[field.key] ?? "").trim().length > 0);
}

// Ink's useInput exposes named keys (backspace, delete, arrows, tab, return,
// escape) and whatever raw text the terminal sent -- nothing about caret
// position. Real cursor movement (left/right navigation, inserting into the
// middle of a string) is exactly what ink-text-input exists to add, and this
// package deliberately does not depend on it (see the brief). Scoped to what
// the interaction actually needs: backspace-from-the-end lets a human undo a
// typo and retype the tail without retyping the whole field, which is the
// bar the brief sets, without building a text-editing engine for a form
// field. Each field is a single line: Enter never inserts a newline (see the
// `key.return` guard below), because these fields hold short prose (an
// intent-sized topic, a chat-length body), not multi-paragraph text, and
// there is no story yet for how Feed.tsx would render an embedded newline.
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

// A stack of fields with focus cycling and an intent cycle -- built once at
// this arity so Task 11 (reply: one field) and Task 14 (new thread: topic +
// body, two fields) are the same component at different arity, not two
// components. Local state only: `values`, `focusedIndex`, and `intent` all
// live here, and there are no fetches or store reads anywhere in this file --
// Task 11 is what wires a real submit handler onto `onSubmit`.
export function Composer({ fields, intent: initialIntent, busy, error, onSubmit, onCancel }: ComposerProps) {
  const [values, setValues] = useState<Record<string, string>>(() => emptyValues(fields));
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [intent, setIntent] = useState<MessageIntent>(initialIntent);

  useInput((input, key) => {
    if (fields.length === 0) return; // nothing to focus or type into

    // A pending send locks the whole form, not only Ctrl-S: letting someone
    // keep editing or cancel while the caller's `onSubmit` is still in
    // flight would let them race a second submit against the first, or
    // cancel out from under a request that has already left. Task 11 clears
    // `busy` once the request settles, and every key here works again then.
    if (busy) return;

    if (key.escape) {
      onCancel();
      return;
    }

    if (key.tab) {
      setFocusedIndex((index) => (index + 1) % fields.length);
      return;
    }

    // Ctrl-I is not usable as its own binding here: in raw mode a terminal
    // sends the exact same byte (0x09) for Tab and for Ctrl-I -- there is no
    // separate wire form for "the Ctrl-I chord" versus "the Tab key" for
    // useInput to tell apart. Confirmed directly against Ink's own
    // parseKeypress (node_modules/ink/build/parse-keypress.js): both `"\t"`
    // and `"\x09"` -- the same string -- produce `{ name: 'tab', ctrl: false
    // }`, because the parser matches the literal tab character before it
    // ever reaches the ctrl+letter branch that would set `ctrl: true`. Two of
    // the brief's four bindings collide as written; cycling intent uses
    // Ctrl-T instead, which Tab cannot produce (`{ name: 't', ctrl: true }`).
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

    // Single-line fields (see the module comment above): Enter never inserts
    // a newline, and any other control/meta chord not handled above is
    // dropped rather than leaking its raw escape sequence into the field.
    if (key.return || key.ctrl || key.meta) return;
    if (!input) return;

    const field = fields[focusedIndex];
    setValues((current) => {
      const next = current[field.key] + input;
      // Clamped, not rejected outright: a fast multi-character write (a
      // paste, or several buffered keystrokes landing in one input event --
      // Composer.test.tsx's own "a single write that crosses maxLength in
      // one event" exercises exactly this) that crosses the boundary keeps
      // whatever fits rather than being dropped in its entirety, the same
      // "hard cap, not a hard stop" behaviour every native maxlength text
      // input already has.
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
