"use client";

import { useState } from "react";
import { ArrowLeft, Cloud, ExternalLink, GitBranch, LockKeyhole, PlugZap, ShieldCheck } from "lucide-react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import type { ConnectorCatalogItem, ConnectorRecord } from "@/lib/workspaceTypes";
import { Banner, Button, Modal, Spinner } from "./ui";
import { Field, INPUT } from "./forms";

const ICON: Record<string, typeof Cloud> = { github: GitBranch };

interface Props {
  onClose: () => void;
  /** called after the connector was saved AND the first sync finished (or failed, with the error text) */
  onConnected: (record: ConnectorRecord, syncError: string | null) => void;
  initialKind?: string;
}

/** Pick a provider, enter read-only credentials, test them with one real call, then connect and sync. */
export default function ConnectorDialog({ onClose, onConnected, initialKind }: Props) {
  const catalog = useResource(api.connectorCatalog);
  const [kind, setKind] = useState<string | null>(initialKind ?? null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"test" | "connect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testOk, setTestOk] = useState<string | null>(null);

  const item: ConnectorCatalogItem | undefined = catalog.data?.find((c) => c.kind === kind);
  const missing = item?.fields.filter((f) => f.required && !values[f.key]?.trim()) ?? [];

  function set(key: string, v: string) {
    setValues((s) => ({ ...s, [key]: v }));
    setTestOk(null);
    setError(null);
  }

  async function test() {
    if (!item) return;
    setBusy("test");
    setError(null);
    setTestOk(null);
    try {
      setTestOk((await api.testConnector(item.kind, values)).message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The connection test failed.");
    } finally {
      setBusy(null);
    }
  }

  async function connect() {
    if (!item) return;
    setBusy("connect");
    setError(null);
    let record: ConnectorRecord | null = null;
    try {
      record = await api.createConnector(item.kind, item.title, values);
      const synced = await api.syncConnector(record.id);
      onConnected(synced.connector, null);
      onClose();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not connect.";
      if (record) {
        // saved but the first sync failed: keep it so the user can fix permissions and press sync again
        onConnected(record, message);
        onClose();
      } else {
        setError(message);
        setBusy(null);
      }
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={item ? `Connect ${item.title}` : "Connect a source"}
      description={item ? undefined : "Read-only connectors pull identities, apps, devices and permissions into your map."}
      width="max-w-xl"
      footer={
        item ? (
          <>
            {!initialKind && (
              <Button variant="ghost" onClick={() => { setKind(null); setError(null); setTestOk(null); }} icon={<ArrowLeft className="h-3.5 w-3.5" />}>
                back
              </Button>
            )}
            <Button variant="secondary" onClick={test} loading={busy === "test"} disabled={missing.length > 0 || busy === "connect"}>
              test connection
            </Button>
            <Button variant="primary" onClick={connect} loading={busy === "connect"} disabled={missing.length > 0 || busy === "test"} icon={<PlugZap className="h-3.5 w-3.5" />}>
              connect &amp; sync
            </Button>
          </>
        ) : (
          <Button variant="ghost" onClick={onClose}>
            close
          </Button>
        )
      }
    >
      {catalog.loading && (
        <div className="flex items-center gap-2 text-xs text-ink-dim">
          <Spinner /> loading connectors…
        </div>
      )}
      {catalog.error && <Banner tone="error">{catalog.error}</Banner>}

      {!item && catalog.data && (
        <ul className="space-y-2">
          {catalog.data.map((c) => {
            const Icon = ICON[c.kind] ?? Cloud;
            return (
              <li key={c.kind}>
                <button
                  type="button"
                  onClick={() => setKind(c.kind)}
                  className="flex w-full items-start gap-3.5 rounded-xl border border-line px-4 py-3.5 text-left transition hover:border-ink-dim hover:bg-raised"
                >
                  <Icon aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-signal" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-ink">{c.title}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-ink-dim">{c.description}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {item && (
        <div className="space-y-4">
          <p className="text-[13px] leading-relaxed text-ink-dim">{item.description}</p>
          <div className="rounded-lg border border-line bg-raised/60 px-3.5 py-3">
            <p className="label-mono !text-[10px]">api permissions to grant (read-only)</p>
            <ul className="font-data mt-2 space-y-1 text-[11.5px] leading-snug text-ink-2">
              {item.required_permissions.map((p) => (
                <li key={p}>· {p}</li>
              ))}
            </ul>
            <a href={item.docs_url} target="_blank" rel="noreferrer" className="text-link mt-2.5 inline-flex items-center gap-1.5 text-xs">
              provider setup guide <ExternalLink aria-hidden="true" className="h-3 w-3" />
            </a>
          </div>

          {item.fields.map((f) => (
            <Field key={f.key} label={f.label} hint={f.help}>
              {f.multiline ? (
                <textarea
                  value={values[f.key] ?? ""}
                  onChange={(e) => set(f.key, e.target.value)}
                  rows={5}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={f.placeholder}
                  className={`${INPUT} font-data scroll-thin text-[11.5px]`}
                />
              ) : (
                <input
                  value={values[f.key] ?? ""}
                  onChange={(e) => set(f.key, e.target.value)}
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder}
                  className={`${INPUT} ${f.secret ? "font-data" : ""}`}
                />
              )}
            </Field>
          ))}

          <p className="flex items-start gap-2 text-[11.5px] leading-snug text-ink-dim">
            <LockKeyhole aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-signal" />
            Secrets are encrypted on this machine and never shown again. ANCHOR only reads from the provider; it never changes anything there.
          </p>

          {testOk && (
            <Banner tone="ok">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" /> {testOk}
              </span>
            </Banner>
          )}
          {error && <Banner tone="error">{error}</Banner>}
        </div>
      )}
    </Modal>
  );
}

// © Adhyayan Kiran Kumar
