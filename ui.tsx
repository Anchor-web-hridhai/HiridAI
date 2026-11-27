"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { SENSITIVITY_META, SEVERITY_META, TYPE_META, scoreColor } from "@/lib/theme";
import type { NodeType, Sensitivity, Severity } from "@/lib/types";

// ------------------------------------------------------------------------------ atoms
export function Badge({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] leading-4 ${className}`}
    >
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const m = SEVERITY_META[severity];
  return (
    <Badge className={`font-data uppercase tracking-wide ${m.chip}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
      {m.label}
    </Badge>
  );
}

export function SensitivityBadge({ sensitivity }: { sensitivity: Sensitivity }) {
  const m = SENSITIVITY_META[sensitivity];
  return <Badge className={m.chip}>{m.label}</Badge>;
}

export function ScopeChip({ scope, tone = "default" }: { scope: string; tone?: "default" | "drift" | "ok" | "risk" }) {
  const cls = {
    default: "border-line-strong bg-raised text-ink",
    drift: "border-drift/50 bg-drift/15 text-drift",
    ok: "border-safe/40 bg-safe/10 text-safe",
    risk: "border-risk/50 bg-risk/15 text-risk line-through decoration-risk/70",
  }[tone];
  return <span className={`font-data inline-block rounded border px-1.5 py-0.5 text-[11px] ${cls}`}>{scope}</span>;
}

export function TypeIcon({ type, className = "h-4 w-4" }: { type: NodeType; className?: string }) {
  const m = TYPE_META[type];
  return <m.Icon aria-hidden="true" className={`${className} ${m.text}`} />;
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-3.5 mt-8 flex items-center justify-between first:mt-0">
      <h3 className="label-mono">{children}</h3>
      {right}
    </div>
  );
}

/** Section header: mono number + label, then a large muted lowercase title ("01 overview / posture overview."). */
export function PanelHeader({
  n,
  label,
  title,
  right,
  children,
}: {
  n: string;
  label: string;
  title: string;
  right?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header>
      <div className="flex items-center justify-between gap-3">
        <p className="label-mono">
          <span className="text-ink-2">{n}</span> {label}
        </p>
        {right}
      </div>
      <h2 className="title mt-3 text-[clamp(1.7rem,1.35rem+1vw,2.15rem)] text-ink-2">{title}</h2>
      {children && <p className="mt-3 max-w-[48ch] text-[14px] leading-relaxed text-ink-dim">{children}</p>}
    </header>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return <Loader2 aria-hidden="true" className={`animate-spin ${className}`} />;
}

export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="font-data inline-flex min-w-[18px] items-center justify-center rounded border border-line-strong bg-surface px-1.5 py-0.5 text-[10px] leading-none text-ink-dim">
      {children}
    </kbd>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`animate-shimmer rounded-md bg-surface ${className}`} />;
}

// ----------------------------------------------------------------------------- buttons
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "warn" | "violet";

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  // off-white fill with dark ink; turns mint on hover
  primary: "border border-ink bg-ink text-midnight hover:border-signal hover:bg-signal",
  secondary: "border border-line-strong text-ink hover:border-ink-dim hover:bg-raised",
  ghost: "border border-transparent text-ink-dim hover:bg-surface hover:text-ink",
  danger: "border border-risk bg-risk text-midnight hover:brightness-110",
  warn: "border border-drift bg-drift text-midnight hover:brightness-110",
  violet: "border border-agent/50 text-agent hover:bg-agent/10",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  className = "",
  children,
  disabled,
  type = "button",
  ...rest
}: {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  loading?: boolean;
  icon?: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const sz = size === "sm" ? "gap-1.5 px-3 py-1.5 text-xs" : "gap-2 px-4 py-2 text-sm";
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center rounded-md font-medium lowercase transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0 ${sz} ${BUTTON_VARIANT[variant]} ${className}`}
      {...rest}
    >
      {loading ? <Spinner className="h-3.5 w-3.5" /> : icon}
      {children}
    </button>
  );
}

export function Tooltip({
  label,
  children,
  side = "bottom",
  className = "",
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
}) {
  const pos = {
    top: "bottom-full left-1/2 mb-1.5 -translate-x-1/2",
    bottom: "top-full left-1/2 mt-1.5 -translate-x-1/2",
    left: "right-full top-1/2 mr-1.5 -translate-y-1/2",
    right: "left-full top-1/2 ml-1.5 -translate-y-1/2",
  }[side];
  return (
    <span className={`group/tt relative inline-flex ${className}`}>
      {children}
      <span
        role="tooltip"
        className={`pointer-events-none invisible absolute z-[60] whitespace-nowrap rounded-md border border-line-strong bg-raised px-2 py-1 text-[11px] text-ink opacity-0 shadow-[var(--shadow-pop)] transition-opacity delay-300 group-hover/tt:visible group-hover/tt:opacity-100 group-focus-within/tt:visible group-focus-within/tt:opacity-100 ${pos}`}
      >
        {label}
      </span>
    </span>
  );
}

export function IconButton({
  label,
  children,
  side = "bottom",
  active = false,
  className = "",
  ...rest
}: {
  label: string;
  side?: "top" | "bottom" | "left" | "right";
  active?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tooltip label={label} side={side}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={rest["aria-pressed"] ?? (active ? true : undefined)}
        className={`flex h-8 w-8 items-center justify-center rounded-md border transition active:translate-y-px disabled:opacity-40 ${
          active
            ? "border-signal text-signal"
            : "border-line-strong bg-midnight text-ink-dim hover:border-ink-dim hover:text-ink"
        } ${className}`}
        {...rest}
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { id: T; label: string; count?: number }[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="inline-flex rounded-md border border-line-strong p-0.5">
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.id)}
            className={`rounded px-2.5 py-1 text-xs transition ${on ? "bg-surface text-ink" : "text-ink-dim hover:text-ink"}`}
          >
            {o.label}
            {o.count !== undefined && <span className="font-data ml-1 opacity-60">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------- feedback
export function Banner({ tone, children }: { tone: "error" | "info" | "ok"; children: React.ReactNode }) {
  const cls = {
    error: "border-risk/40 bg-risk/10 text-risk",
    info: "border-signal/30 bg-signal/10 text-ink",
    ok: "border-safe/40 bg-safe/10 text-safe",
  }[tone];
  const Icon = tone === "error" ? AlertTriangle : tone === "ok" ? CheckCircle2 : Info;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-snug ${cls}`}>
      <Icon aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line px-6 py-8 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-line bg-raised">
        {icon}
      </div>
      <p className="text-sm font-medium text-ink">{title}</p>
      {children && <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-dim">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------- modal
/** Accessible modal: focus trap, Esc / backdrop to close, restores focus on close. */
export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = "max-w-md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  width?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusables = () =>
      Array.from(
        panel?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [],
      );
    (panel?.querySelector<HTMLElement>("[data-autofocus]") ?? focusables()[0] ?? panel)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <div aria-hidden="true" onClick={onClose} className="absolute inset-0 animate-fade bg-black/60 backdrop-blur-[3px]" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`relative flex max-h-[88vh] w-full animate-pop flex-col rounded-2xl border border-line-strong bg-raised shadow-[var(--shadow-pop)] ${width}`}
      >
        <div className="flex items-start gap-3 border-b border-line px-6 py-5">
          <div className="min-w-0 flex-1">
            <h2 className="title text-lg">{title}</h2>
            {description && <p className="mt-1 text-xs leading-relaxed text-ink-dim">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-md p-1 text-ink-dim transition hover:bg-surface hover:text-ink"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-3 border-t border-line px-6 py-4">{footer}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------- data viz
/** Circular risk gauge. */
export function ScoreRing({
  score,
  level,
  size = 56,
  stroke = 5,
  showLabel = true,
}: {
  score: number;
  level: Severity;
  size?: number;
  stroke?: number;
  showLabel?: boolean;
}) {
  const color = scoreColor(level);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#e8ebe41f" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="butt"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.min(100, Math.max(0, score)) / 100)}
          style={{ transition: "stroke-dashoffset 0.9s cubic-bezier(0.22,1,0.36,1), stroke 0.4s" }}
        />
      </svg>
      {showLabel && (
        <span
          className="font-data absolute inset-0 flex items-center justify-center font-semibold"
          style={{ color, fontSize: size * 0.34 }}
        >
          {score}
        </span>
      )}
    </div>
  );
}

/** Tiny trend line with an area fill and an end dot. */
export function Sparkline({
  values,
  color,
  width = 84,
  height = 28,
}: {
  values: number[];
  color: string;
  width?: number;
  height?: number;
}) {
  const single = values.length < 2;
  const pts = single ? [values[0] ?? 0, values[0] ?? 0] : values;
  const min = Math.min(...pts, 0);
  const max = Math.max(...pts, 100);
  const x = (i: number) => (i / (pts.length - 1)) * (width - 6) + 3;
  const y = (v: number) => height - 3 - ((v - min) / (max - min || 1)) * (height - 6);
  const line = pts.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(pts.length - 1)},${height} L${x(0)},${height} Z`;
  const last = pts[pts.length - 1];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Risk score trend, latest ${last}`}>
      {/* with only the starting point there is no trend yet: show a dashed baseline instead of an area */}
      {!single && <path d={area} fill={color} opacity={0.14} />}
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={single ? 1.2 : 1.6}
        strokeDasharray={single ? "3 3" : undefined}
        opacity={single ? 0.6 : 1}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={x(pts.length - 1)} cy={y(last)} r={2.4} fill={color} />
    </svg>
  );
}

/** Stacked horizontal bar of severities. */
export function SeverityBar({ counts }: { counts: Record<Severity, number> }) {
  const total = counts.critical + counts.high + counts.medium + counts.low;
  const order: Severity[] = ["critical", "high", "medium", "low"];
  if (!total) {
    return <div className="h-2 rounded-full bg-safe/30" aria-label="No findings" />;
  }
  return (
    <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={order.map((s) => `${counts[s]} ${s}`).join(", ")}>
      {order
        .filter((s) => counts[s] > 0)
        .map((s) => (
          <div key={s} className={SEVERITY_META[s].dot} style={{ flexGrow: counts[s] }} />
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------------- paths
/** A multi-hop chain of entities: A -> B -> C. Nodes are clickable when a handler is given. */
export function PathChainView({
  nodes,
  labels,
  types,
  onNodeClick,
  tone = "default",
}: {
  nodes: string[];
  labels: Record<string, string>;
  types?: Record<string, NodeType>;
  onNodeClick?: (id: string) => void;
  tone?: "default" | "risk";
}) {
  const pill =
    tone === "risk"
      ? "border-risk/40 bg-risk/10 text-risk hover:border-risk"
      : "border-line-strong bg-raised text-ink hover:border-signal/60";
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      {nodes.map((id, i) => {
        const inner = (
          <>
            {types?.[id] && <TypeIcon type={types[id]} className="h-3 w-3" />}
            {labels[id] ?? id}
          </>
        );
        return (
          <span key={`${id}-${i}`} className="flex items-center gap-1">
            {i > 0 && <ArrowRight aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-dim" />}
            {onNodeClick ? (
              <button
                type="button"
                onClick={() => onNodeClick(id)}
                title={id}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition ${pill}`}
              >
                {inner}
              </button>
            ) : (
              <span title={id} className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 ${pill}`}>
                {inner}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

// re-export for convenience
export { TYPE_META };

/* a.k.k. — Adhyayan Kiran Kumar */
