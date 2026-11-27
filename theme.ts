import { AppWindow, Bot, Database, Laptop, User, type LucideIcon } from "lucide-react";
import type { Category, NodeType, Sensitivity, Severity, Verdict } from "./types";

/** Raw colours for canvas / SVG code. Keep in sync with the tokens in globals.css. */
export const COLORS = {
  accent: "#84d9a0",
  signal: "#84d9a0",
  agent: "#b9a8ec",
  drift: "#e5b766",
  risk: "#ee8f82",
  safe: "#84d9a0",
  open: "#9db8e6",
  ink: "#e8ebe4",
  ink2: "#b3b8ad",
  dim: "#8a9086",
  midnight: "#0c0e0c",
  raised: "#121512",
  surface: "#181b17",
  line: "#e8ebe417",
  lineStrong: "#e8ebe430",
} as const;

/** Full literal class strings so Tailwind can see them. */
export const SEVERITY_META: Record<Severity, { label: string; chip: string; dot: string; text: string }> = {
  critical: { label: "Critical", chip: "border-risk/40 bg-risk/10 text-risk", dot: "bg-risk", text: "text-risk" },
  high: { label: "High", chip: "border-drift/40 bg-drift/10 text-drift", dot: "bg-drift", text: "text-drift" },
  medium: { label: "Medium", chip: "border-open/40 bg-open/10 text-open", dot: "bg-open", text: "text-open" },
  low: { label: "Low", chip: "border-safe/40 bg-safe/10 text-safe", dot: "bg-safe", text: "text-safe" },
};

export const SENSITIVITY_META: Record<Sensitivity, { label: string; chip: string }> = {
  critical: { label: "Critical data", chip: "border-risk/40 bg-risk/10 text-risk" },
  high: { label: "High sensitivity", chip: "border-drift/40 bg-drift/10 text-drift" },
  medium: { label: "Medium sensitivity", chip: "border-line-strong text-ink-dim" },
  low: { label: "Low sensitivity", chip: "border-line-strong text-ink-dim" },
};

export const TYPE_META: Record<NodeType, { label: string; Icon: LucideIcon; text: string }> = {
  user: { label: "User", Icon: User, text: "text-ink" },
  app: { label: "Third-party app", Icon: AppWindow, text: "text-open" },
  ai_agent: { label: "AI agent", Icon: Bot, text: "text-agent" },
  resource: { label: "Cloud resource", Icon: Database, text: "text-ink-2" },
  device: { label: "Device", Icon: Laptop, text: "text-ink-2" },
};

export const CATEGORY_META: Record<Category, { label: string; chip: string }> = {
  permission_afterlife: { label: "Permission Afterlife", chip: "border-risk/40 bg-risk/10 text-risk" },
  purpose_drift: { label: "Purpose Drift", chip: "border-drift/40 bg-drift/10 text-drift" },
  ai_agent_exposure: { label: "AI Agent Guardian", chip: "border-agent/40 bg-agent/10 text-agent" },
  device_posture: { label: "Device posture", chip: "border-open/40 bg-open/10 text-open" },
  identity_hygiene: { label: "Identity hygiene", chip: "border-signal/40 bg-signal/10 text-signal" },
};

export const VERDICT_META: Record<
  Verdict,
  { label: string; box: string; text: string; bar: string; color: string }
> = {
  HIGH_RISK_BLOCK: {
    label: "High risk - block",
    box: "border-risk/40 bg-risk/[0.07]",
    text: "text-risk",
    bar: "bg-risk",
    color: COLORS.risk,
  },
  REVIEW_REQUIRED: {
    label: "Review required",
    box: "border-drift/40 bg-drift/[0.07]",
    text: "text-drift",
    bar: "bg-drift",
    color: COLORS.drift,
  },
  LOW_RISK_SAFE: {
    label: "Low risk - safe",
    box: "border-safe/40 bg-safe/[0.07]",
    text: "text-safe",
    bar: "bg-safe",
    color: COLORS.safe,
  },
};

export function scoreColor(level: Severity): string {
  return { critical: COLORS.risk, high: COLORS.drift, medium: COLORS.open, low: COLORS.safe }[level];
}

export function prettyRelationship(rel: string): string {
  return rel.replace(/_/g, " ");
}

/* ak·2 */ export const __w2 = "cmFtdUsgbmFyaUsgbmF5YXloZEE=";
