"use client";
import React from "react";
import CopyKeyButton from "./CopyKeyButton";

/** Shows a freshly issued SDK key. Keys are stored hashed, so this is the only time it's visible. */
export default function NewKeyNotice({ apiKey, label, onDismiss }: { apiKey: string; label: string; onDismiss: () => void }) {
  return (
    <div role="status" className="border border-amber-300 bg-amber-50 rounded p-3 mb-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-amber-900">{label}</div>
          <div className="text-xs text-amber-800 mb-1">Copy it now. For security it won&apos;t be shown again.</div>
          <div className="font-mono text-sm break-all">{apiKey}</div>
        </div>
        <div className="flex flex-col items-end gap-2 shrink-0">
          <CopyKeyButton apiKey={apiKey} />
          <button className="text-xs text-gray-600 underline" onClick={onDismiss}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
