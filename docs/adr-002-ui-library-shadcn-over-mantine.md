# ADR-002: Use shadcn/ui over Mantine for the React frontend

Date: 2026-07-19
Status: Accepted

## Context

The agent-collab frontend is being migrated from Vue to React. The original
migration design (`docs/specs/2026-07-18-frontend-react-mantine-migration-design.md`)
chose Mantine 8 as the component library, on the stated goal of aligning
agent-collab with the rest of Made I.T.'s React web work.

The Mantine build progressed well: the platform foundation and all three feature
seams (inbox, workspace, context) were built, reviewed, and merged, with 163
tests green. But a brand-fidelity problem surfaced and was confirmed visually:
Mantine's `Badge` hardcodes a `border-radius: 1000px` pill that no theme setting
overrides. The Made I.T. brand's defining signature is **zero radius
everywhere**, so status and mention chips render as rounded pills against
otherwise razor-square surfaces, and the crack recurs on every pill/chip surface.

A one-slice evaluation spike (`spike/shadcn-tailwind-reskin`) re-skinned the
shell + inbox in shadcn/ui + Tailwind against the same brand tokens and the same
framework-agnostic logic. Findings:

- shadcn renders the brand uniformly zero-radius by construction, because every
  primitive is owned code that inherits `--radius: 0`. The badge problem
  disappears.
- The switch cost is bounded: the framework-agnostic layer (TanStack Query
  hooks, the UI-state reducer, the WebSocket invalidator, markdown/mentions,
  selectors) is untouched by either choice. The shadcn component code came in
  within 5% of Mantine's line count for the same slice; the real cost is a
  one-time primitive kit (~10 files / ~250 lines of Radix wrappers) paid once,
  not a per-component rebuild.

## Decision

Adopt **shadcn/ui + Tailwind** as the component library, replacing Mantine.

The deciding reframe (from the maintainer): the real cross-repo requirement is
**unifying on React so the logic and rendering model is familiar when returning
to a repo after time away** — which both options satisfy equally, since that
layer is framework-agnostic. "Match every dependency to the other repos" was a
proxy for that goal, and it is the proxy that drove the original Mantine choice
despite the zero-radius friction being flagged at the outset. With the real
requirement preserved either way, brand fidelity becomes the deciding axis, and
shadcn holds the zero-radius, no-accent-hue line that Mantine structurally
cannot.

agent-collab is the flagship internal tool that will seed the shared Made I.T.
component layer, so anchoring it on a kit that can express the brand exactly
matters more here than matching an existing dependency list.

## Consequences

- The framework-agnostic layer (queries, reducer, WebSocket, markdown/mentions,
  format, all selectors) is kept as-is. It is reviewed and green; it does not
  churn.
- The Mantine component layer (the `AppShell` shell + the three seams' `.tsx`
  presentation) is re-skinned onto the shadcn primitive kit. The seams remain
  disjoint, so the re-skin parallelizes the same way the original build did.
- `@mantine/core` + `@mantine/hooks` are dropped; Tailwind + a small set of
  Radix primitives (`react-tooltip`, `react-scroll-area`, `react-collapsible`,
  `react-slot`) + `class-variance-authority` / `clsx` / `tailwind-merge` are
  added. `@tabler/icons-react` is retained (no `lucide-react`).
- The Made I.T. brand moves from a Mantine `createTheme` module to a Tailwind
  `@theme` + CSS-variable layer; the tokens themselves are unchanged.
- Serving is unaffected: the build still emits `frontend/dist` with an `assets/`
  subdir, so `main.py` and the Dockerfile need no change.
- The merged Mantine work is preserved on `feat/frontend-react-mantine-migration`
  and the spike on `spike/shadcn-tailwind-reskin`; nothing is deleted until the
  shadcn build reaches parity.

## Alternatives considered

- **Finish on Mantine, document the badge as a known cosmetic limitation.**
  Fastest to done (the Mantine build is ~90% complete), but permanently accepts
  a visible break in the brand's signature move on every chip surface, on the
  tool meant to seed the shared component layer. Rejected on brand grounds.
