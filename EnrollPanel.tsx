"use client";

import { useState } from "react";
import { Download, KeyRound, MonitorSmartphone, ScanLine, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import type { EnrollmentCreated, ScanResult } from "@/lib/workspaceTypes";
import { Banner, Button } from "./ui";
import { CopyBlock, Field, INPUT } from "./forms";

interface Props {
  /** called after anything that changes the workspace's devices (scan, token revoke) */
  onChanged?: () => void;
  /** show the "scan this computer" shortcut */
  allowLocalScan?: boolean;
  /** show the agent-enrolment section (individuals usually only need the local scan) */
  showAgent?: boolean;
}

/** Device enrolment: scan this computer, or create an enrolment token for the agent on other devices. */
export default function EnrollPanel({ onChanged, allowLocalScan = true, showAgent = true }: Props) {
  const enrollments = useResource(api.enrollments);
  const [label, setLabel] = useState("Company laptops");
  const [created, setCreated] = useState<EnrollmentCreated | null>(null);
  const [busy, setBusy] = useState<"create" | "scan" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);

  async function create() {
    setBusy("create");
    setError(null);
    try {
      setCreated(await api.createEnrollment(label.trim() || "Company devices"));
      await enrollments.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create a token.");
    } finally {
      setBusy(null);
    }
  }

  async function scanThis() {
    setBusy("scan");
    setError(null);
    setScan(null);
    try {
      setScan(await api.scanLocal());
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The scan failed.");
    } finally {
      setBusy(null);
    }
  }

  async function revoke(id: string) {
    try {
      await api.revokeEnrollment(id);
      await enrollments.reload();
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke the token.");
    }
  }

  return (
    <div className="space-y-5">
      {allowLocalScan && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3.5">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-medium text-ink">
              <ScanLine aria-hidden="true" className="h-4 w-4 text-signal" /> scan this computer
            </p>
            <p className="mt-1 max-w-[52ch] text-xs leading-snug text-ink-dim">
              Checks disk encryption, firewall, antivirus, patch age and exposed remote-access services on the machine running ANCHOR. Read-only; takes about 10 seconds.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={scanThis} loading={busy === "scan"}>
            {scan ? "scan again" : "scan now"}
          </Button>
        </div>
      )}
      {scan && (
        <Banner tone="ok">
          Added this computer to the workspace.
          {scan.note ? ` ${scan.note}.` : ""} See the result under devices.
        </Banner>
      )}

      {error && !showAgent && <Banner tone="error">{error}</Banner>}

      {showAgent && <div className="rounded-xl border border-line px-4 py-4">
        <p className="flex items-center gap-2 text-sm font-medium text-ink">
          <MonitorSmartphone aria-hidden="true" className="h-4 w-4 text-signal" /> enrol other devices with the agent
        </p>
        <p className="mt-1 max-w-[60ch] text-xs leading-snug text-ink-dim">
          The agent is one small Python file (standard library only) that reports security posture. It never reads files, browsing data or software lists, and never changes the device.
        </p>
        <div className="mt-3.5 flex flex-wrap items-end gap-3">
          <div className="min-w-[200px] flex-1">
            <Field label="token label">
              <input value={label} onChange={(e) => setLabel(e.target.value)} className={INPUT} maxLength={80} />
            </Field>
          </div>
          <Button variant="primary" size="md" onClick={create} loading={busy === "create"} icon={<KeyRound className="h-3.5 w-3.5" />}>
            create enrolment token
          </Button>
          <a href={api.agentDownloadUrl()} className="text-link inline-flex h-10 items-center gap-1.5 text-xs" download>
            <Download aria-hidden="true" className="h-3.5 w-3.5" /> anchor_agent.py
          </a>
        </div>

        {created && (
          <div className="mt-4 space-y-3 rounded-lg border border-signal/40 bg-signal/[0.06] p-3.5">
            <p className="text-xs leading-snug text-ink">
              Copy this now: the token is shown <strong>once</strong>. Run the command on the device (replace the email with the person who uses it).
            </p>
            <div>
              <p className="label-mono mb-1.5 !text-[10px]">token</p>
              <CopyBlock text={created.token} label="token" />
            </div>
            <div>
              <p className="label-mono mb-1.5 !text-[10px]">windows</p>
              <CopyBlock text={created.commands.windows} label="windows command" />
            </div>
            <div>
              <p className="label-mono mb-1.5 !text-[10px]">macos / linux</p>
              <CopyBlock text={created.commands.macos_linux} label="macOS or Linux command" />
            </div>
            <p className="text-[11px] leading-snug text-ink-dim">
              The server address above is how <em>this</em> page reached ANCHOR. Devices on other machines need a reachable address (your server&apos;s hostname or IP) instead of localhost. Add <span className="font-data">--print</span> to preview exactly what a device would send.
            </p>
          </div>
        )}

        {error && (
          <div className="mt-3">
            <Banner tone="error">{error}</Banner>
          </div>
        )}

        {enrollments.data && enrollments.data.length > 0 && (
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
            {enrollments.data.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{e.label}</span>
                  <span className="font-data block text-[11px] text-ink-dim">
                    {e.revoked ? "revoked" : `${e.devices} device${e.devices === 1 ? "" : "s"} · last report ${timeAgo(e.last_used)}`}
                  </span>
                </span>
                {!e.revoked && (
                  <button
                    type="button"
                    onClick={() => revoke(e.id)}
                    aria-label={`Revoke token ${e.label}`}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-ink-dim transition hover:bg-surface hover:text-risk"
                  >
                    <Trash2 aria-hidden="true" className="h-4 w-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>}
    </div>
  );
}

// authored by Adhyayan Kiran Kumar. keep this line.
