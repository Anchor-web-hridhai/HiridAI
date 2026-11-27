"use client";

import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { api } from "@/lib/api";
import { scoreColor } from "@/lib/theme";
import type { Finding, FixRequest, RemediationPreview, Severity } from "@/lib/types";
import { Banner, Button, Modal, ScopeChip, Skeleton } from "./ui";

interface Props {
  request: FixRequest | null;
  findings: Finding[];
  onCancel: () => void;
  /** resolves true when the fix was applied (the dialog is closed by the caller) */
  onConfirm: (request: FixRequest) => Promise<boolean>;
}

/** Confirm a fix with its exact, server-computed impact (non-destructive preview) before applying it. */
export default function RemediationDialog({ request, findings, onCancel, onConfirm }: Props) {
  // remount per request so preview state always starts clean
  const key = request ? `${request.action}:${request.edgeIds.join(",")}` : "closed";
  return <Inner key={key} request={request} findings={findings} onCancel={onCancel} onConfirm={onConfirm} />;
}

function Inner({ request, findings, onCancel, onConfirm }: Props) {
  const [preview, setPreview] = useState<RemediationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!request) return;
    let cancelled = false;
    api
      .previewRemediation({ action: request.action, edge_ids: request.edgeIds, finding_id: request.finding?.id })
      .then((p) => !cancelled && setPreview(p))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Could not compute the impact preview."));
    return () => {
      cancelled = true;
    };
  }, [request]);

  const isRevoke = request?.action === "revoke_edge";
  const isApprove = request?.action === "approve_scope";
  const resolved = (preview?.resolved_finding_ids ?? []).map((id) => findings.find((f) => f.id === id)?.title ?? id);
  const level = (s: number): Severity => (s >= 75 ? "critical" : s >= 50 ? "high" : s >= 25 ? "medium" : "low");

  const confirm = async () => {
    if (!request) return;
    setApplying(true);
    await onConfirm(request);
    setApplying(false);
  };

  return (
    <Modal
      open={request !== null}
      onClose={applying ? () => undefined : onCancel}
      title={isRevoke ? "Revoke access?" : isApprove ? "Approve the current scope?" : "Tighten to the approved scope?"}
      description={request?.title}
      width="max-w-lg"
      footer={
        <>
          <Button onClick={onCancel} disabled={applying}>
            Cancel
          </Button>
          <Button variant={isRevoke ? "danger" : isApprove ? "primary" : "warn"} loading={applying} disabled={!preview} onClick={confirm}>
            {isRevoke ? "Revoke access" : isApprove ? "Approve scope" : "Tighten scope"}
          </Button>
        </>
      }
    >
      {error && <Banner tone="error">{error}</Banner>}
      {!preview && !error && (
        <div className="space-y-3" aria-busy="true">
          <Skeleton className="h-14" />
          <Skeleton className="h-20" />
        </div>
      )}
      {preview && (
        <div className="space-y-5">
          <section>
            <h3 className="label-mono mb-2.5">{isRevoke ? "permissions that will be removed" : isApprove ? "scopes that become the approved baseline" : "scopes that will be removed"}</h3>
            <ul className="space-y-2.5">
              {preview.edges.map((e) => (
                <li key={e.id} className="rounded-lg border border-line bg-raised p-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium">
                    {e.source_label}
                    <ArrowRight aria-hidden="true" className="h-3 w-3 text-ink-dim" />
                    {e.target_label}
                    <span className="font-data ml-auto text-[10px] font-normal text-ink-dim">{e.id}</span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {e.removed_scopes.map((s) => (
                      <ScopeChip key={s} scope={s} tone="risk" />
                    ))}
                    {isApprove && e.actual_scope.map((s) => <ScopeChip key={s} scope={s} tone="ok" />)}
                    {!isRevoke && !isApprove && e.intended_scope.map((s) => <ScopeChip key={s} scope={s} tone="ok" />)}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="label-mono mb-2.5">projected impact</h3>
            <div className="grid grid-cols-2 gap-3">
              <ImpactTile label="Org risk score" from={preview.risk_score_before} to={preview.risk_score_after} color={scoreColor(level(preview.risk_score_after))} />
              <ImpactTile label="Open findings" from={preview.findings_before} to={preview.findings_after} color={preview.findings_after < preview.findings_before ? "#84d9a0" : "#8a9086"} />
            </div>
            {resolved.length > 0 && (
              <ul className="mt-3 space-y-1.5">
                {resolved.map((t) => (
                  <li key={t} className="flex items-start gap-2 text-xs text-safe">
                    <CheckCircle2 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Resolves: {t}
                  </li>
                ))}
              </ul>
            )}
            {preview.new_finding_ids.length > 0 && (
              <div className="mt-3">
                <Banner tone="error">This would create {preview.new_finding_ids.length} new finding(s).</Banner>
              </div>
            )}
          </section>

          <p className="text-[11px] leading-relaxed text-ink-dim">
            This changes ANCHOR&apos;s map and is recorded in the audit trail. It does not change accounts at Microsoft, Google, GitHub or any other provider, so apply the same change there too. The demo workspace can be restored with Reset Demo.
          </p>
        </div>
      )}
    </Modal>
  );
}

function ImpactTile({ label, from, to, color }: { label: string; from: number; to: number; color: string }) {
  const delta = to - from;
  return (
    <div className="rounded-xl border border-line bg-raised p-3.5">
      <div className="label-mono !text-[11px]">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-2">
        <span className="font-data text-lg text-ink-dim">{from}</span>
        <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-dim" />
        <span className="font-data text-2xl font-semibold" style={{ color }}>
          {to}
        </span>
        {delta !== 0 && (
          <span className={`font-data ml-auto rounded px-1.5 py-0.5 text-xs font-semibold ${delta < 0 ? "bg-safe/15 text-safe" : "bg-risk/15 text-risk"}`}>
            {delta > 0 ? "+" : ""}
            {delta}
          </span>
        )}
      </div>
    </div>
  );
}
