// src/constants.ts
// Centralized constants for OrchestKit demo videos

import { TOTALS } from "../../docs/site/lib/generated/shared-data";

/**
 * OrchestKit stats. The counts come from the generated plugin totals
 * (docs/site/lib/generated/shared-data.ts), so a demo cannot drift from them.
 */
export const ORCHESTKIT_STATS = {
  skills: TOTALS.skills,
  agents: TOTALS.agents,
  hooks: TOTALS.hooks,
  ccVersion: "CC 2.1.33+",
  // Uppercase aliases for backward compatibility
  SKILLS: TOTALS.skills,
  AGENTS: TOTALS.agents,
  HOOKS: TOTALS.hooks,
} as const;

/**
 * Video configuration defaults
 */
export const VIDEO_CONFIG = {
  fps: 30,
  width: 1920,
  height: 1080,
  verticalWidth: 1080,
  verticalHeight: 1920,
} as const;

/**
 * Color palette
 */
export const COLORS = {
  primary: "#8b5cf6",
  secondary: "#22c55e",
  accent: "#06b6d4",
  warning: "#f59e0b",
  error: "#ef4444",
  pink: "#ec4899",
  orange: "#f97316",
  background: "#0a0a0f",
  surface: "#1a1a2e",
} as const;
