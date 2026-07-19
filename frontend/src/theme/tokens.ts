// Monochrome ink ramp. The brand's chosen values (#0f172a/#1e293b/#475569/#64748b)
// are points on the Tailwind slate ramp; the full ramp gives Mantine its 10 shades.
import type { MantineColorsTuple } from "@mantine/core";

export const inkScale: MantineColorsTuple = [
  "#f8fafc", "#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8",
  "#64748b", "#475569", "#334155", "#1e293b", "#0f172a",
];

export const brand = {
  fontSans: '"Inter", "SF Pro Display", "Segoe UI", "Helvetica Neue", Arial, sans-serif',
  fontMono: '"IBM Plex Mono", "SFMono-Regular", "SF Mono", Consolas, "Liberation Mono", monospace',
  space: { xs: "8px", sm: "16px", md: "24px", lg: "32px", xl: "48px" },
} as const;
