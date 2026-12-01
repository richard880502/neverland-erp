"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { DocumentSheetKind } from "@/lib/document-sheet-settings";

export function DocumentSheetSettings({ kind, title, spreadsheetId, templateTab: initialTemplateTab }: {
  kind: DocumentSheetKind; title: string; spreadsheetId: string; templateTab: string;
}) {
  const router = useRouter();
  const [sheetReference, setSheetReference] = useState(spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : "");
  const [templateTab, setTemplateTab] = useState(initialTemplateTab);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const response = await fetch("/api/sheet-template-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, sheetReference, templateTab }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "無法儲存公版設定");
      setSheetReference(`https://docs.google.com/spreadsheets/d/${result.spreadsheetId}/edit`);
      setTemplateTab(result.templateTab);
      setMessage({ error: false, text: `${title}公版已儲存。` });
      router.refresh();
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : "無法儲存公版設定" });
    } finally {
      setSaving(false);
    }
  }

  return <form className="panel" onSubmit={save}>
      <div className="panel-header"><h2>{title}</h2></div>
      <div className="billing-two-col">
        <div className="field">
          <label htmlFor={`${kind}-sheet-link`}>Google 試算表連結</label>
          <input className="input" id={`${kind}-sheet-link`} value={sheetReference} onChange={(event) => {
            setSheetReference(event.target.value);
            if (/[?#&]gid=\d+/.test(event.target.value)) setTemplateTab("");
          }}
            placeholder="https://docs.google.com/spreadsheets/d/…" maxLength={500} disabled={saving} required />
        </div>
        <div className="field">
          <label htmlFor={`${kind}-template-tab`}>公版頁籤名稱</label>
          <input className="input" id={`${kind}-template-tab`} value={templateTab} onChange={(event) => setTemplateTab(event.target.value)}
            placeholder="連結已指定頁籤時可留空" maxLength={100} disabled={saving} />
        </div>
      </div>
      {message && <p className={message.error ? "form-error" : "billing-autofill-note"} role={message.error ? "alert" : "status"}>{message.text}</p>}
      <div className="header-actions">
        <button className="btn btn-primary" disabled={saving}>{saving ? "驗證並儲存中…" : "驗證並儲存"}</button>
      </div>
    </form>;
}
