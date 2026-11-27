"use client";

import { useRef, useState } from "react";
import { Download, FileUp, Upload } from "lucide-react";
import { api } from "@/lib/api";
import { download, readFileText } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import type { ImportKind, ImportPreview, ImportResult } from "@/lib/workspaceTypes";
import { Banner, Button, Modal, Segmented, Spinner } from "./ui";
import { INPUT } from "./forms";

const KINDS: { id: ImportKind; label: string }[] = [
  { id: "people", label: "people" },
  { id: "devices", label: "devices" },
  { id: "apps", label: "apps" },
  { id: "resources", label: "data" },
  { id: "permissions", label: "permissions" },
];

interface Props {
  onClose: () => void;
  onDone: (result: ImportResult, kind: ImportKind) => void;
  initialKind?: ImportKind;
}

/** Upload or paste a CSV/JSON export, validate it row by row, then import. Mount it only while it is open. */
export default function ImportDialog({ onClose, onDone, initialKind = "people" }: Props) {
  const templates = useResource(api.importTemplates);
  const [kind, setKind] = useState<ImportKind>(initialKind);
  const [content, setContent] = useState("");
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const template = templates.data?.find((t) => t.kind === kind);

  function edit(next: string, fmt: "csv" | "json" = format) {
    setContent(next);
    setFormat(fmt);
    setPreview(null);
    setError(null);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const text = await readFileText(file);
      setFileName(file.name);
      edit(text, file.name.toLowerCase().endsWith(".json") ? "json" : "csv");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that file.");
    }
  }

  async function validate() {
    setBusy("preview");
    setError(null);
    try {
      setPreview(await api.importPreview(kind, content, format));
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : "Validation failed.");
    } finally {
      setBusy(null);
    }
  }

  async function commit() {
    setBusy("commit");
    setError(null);
    try {
      const result = await api.importCommit(kind, content, format);
      onDone(result, kind);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed.");
      setBusy(null);
    }
  }

  const importable = preview ? preview.counts.nodes_new + preview.counts.nodes_existing + preview.counts.edges_new + preview.counts.edges_existing : 0;

  return (
    <Modal
      open
      onClose={onClose}
      title="Import data"
      description="Every system can export a CSV. Validate first: nothing changes until you press import."
      width="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            cancel
          </Button>
          {!preview ? (
            <Button variant="primary" onClick={validate} loading={busy === "preview"} disabled={!content.trim()} icon={<FileUp className="h-3.5 w-3.5" />}>
              validate
            </Button>
          ) : (
            <Button variant="primary" onClick={commit} loading={busy === "commit"} disabled={importable === 0} icon={<Upload className="h-3.5 w-3.5" />}>
              import {importable} {importable === 1 ? "record" : "records"}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <Segmented ariaLabel="What to import" options={KINDS} value={kind} onChange={(k) => { setKind(k); edit(content); }} />

        {templates.loading ? (
          <div className="flex items-center gap-2 text-xs text-ink-dim">
            <Spinner /> loading templates…
          </div>
        ) : template ? (
          <div className="rounded-lg border border-line bg-raised/60 px-3.5 py-3">
            <p className="text-[13px] leading-snug text-ink-2">{template.description}</p>
            <p className="font-data mt-2 text-[11px] leading-relaxed text-ink-dim">columns: {template.columns.join(", ")}</p>
            <button
              type="button"
              onClick={() => download(`anchor-${kind}-template.csv`, template.csv)}
              className="text-link mt-2 inline-flex items-center gap-1.5 text-xs"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5" /> download a template with examples
            </button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <input ref={fileRef} type="file" accept=".csv,.tsv,.json,.txt,text/csv,application/json" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} aria-label="Choose a CSV or JSON file" />
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} icon={<FileUp className="h-3.5 w-3.5" />}>
            choose a file
          </Button>
          <span className="font-data min-w-0 truncate text-[11px] text-ink-dim">{fileName ?? "or paste below (CSV or JSON)"}</span>
        </div>
        <textarea
          value={content}
          onChange={(e) => edit(e.target.value, content.trimStart().startsWith("[") || content.trimStart().startsWith("{") ? "json" : "csv")}
          rows={6}
          spellCheck={false}
          aria-label="CSV or JSON content"
          placeholder={template ? template.csv : ""}
          className={`${INPUT} font-data scroll-thin text-[11.5px] leading-relaxed`}
        />

        {error && <Banner tone="error">{error}</Banner>}

        {preview && (
          <div className="space-y-3" aria-live="polite">
            <div className="grid grid-cols-3 gap-2">
              <Stat label="rows read" value={preview.rows} />
              <Stat label="new" value={preview.counts.nodes_new + preview.counts.edges_new} tone="ok" />
              <Stat label="will update" value={preview.counts.nodes_existing + preview.counts.edges_existing} />
            </div>
            {preview.errors.length > 0 && (
              <Banner tone="error">
                <p className="font-medium">{preview.errors.length} row{preview.errors.length === 1 ? "" : "s"} will be skipped</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {preview.errors.slice(0, 5).map((e) => (
                    <li key={`${e.row}-${e.message}`}>row {e.row}: {e.message}</li>
                  ))}
                  {preview.errors.length > 5 && <li>…and {preview.errors.length - 5} more</li>}
                </ul>
              </Banner>
            )}
            {preview.warnings.length > 0 && (
              <Banner tone="info">
                <ul className="list-disc space-y-0.5 pl-4">
                  {preview.warnings.slice(0, 4).map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </Banner>
            )}
            {preview.sample.length > 0 && (
              <div className="overflow-hidden rounded-lg border border-line">
                <table className="w-full text-left text-xs">
                  <thead className="label-mono bg-raised !text-[10px]">
                    <tr>
                      <th className="px-3 py-2 font-normal">name</th>
                      <th className="px-3 py-2 font-normal">type</th>
                      <th className="px-3 py-2 font-normal">detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.slice(0, 6).map((s) => (
                      <tr key={s.id} className="border-t border-line">
                        <td className="max-w-[220px] truncate px-3 py-1.5 text-ink">{s.label}</td>
                        <td className="font-data px-3 py-1.5 text-ink-dim">{s.type}</td>
                        <td className="font-data max-w-[180px] truncate px-3 py-1.5 text-ink-dim">{s.department || s.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" }) {
  return (
    <div className="rounded-lg border border-line px-3 py-2">
      <p className="label-mono !text-[10px]">{label}</p>
      <p className={`font-data mt-1 text-lg ${tone === "ok" ? "text-safe" : "text-ink"}`}>{value}</p>
    </div>
  );
}

/* coded by adhyayan kiran kumar */
