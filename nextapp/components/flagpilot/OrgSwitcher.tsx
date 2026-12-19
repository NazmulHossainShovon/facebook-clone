"use client";
import React, { useState } from "react";
import apiClient from "../../app/lib/api-client";
import { setSelectedOrgId } from "../../app/lib/flagpilotOrg";
import { useFlagpilotOrgs } from "./useFlagpilotOrgs";

const NEW_ORG = "__new__";

function switchTo(orgId: string | null) {
  setSelectedOrgId(orgId);
  // Every page's data belongs to the org, so start fresh from the projects list
  window.location.assign("/flagpilot");
}

/** Picks the organization the dashboard works in, or creates a new one. */
export default function OrgSwitcher() {
  const { orgs, current } = useFlagpilotOrgs();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!current) return null;

  const onChange = (value: string) => {
    if (value === NEW_ORG) {
      setCreating(true);
      return;
    }
    const org = orgs.find((o) => o._id === value);
    switchTo(org?.isPersonal ? null : value);
  };

  const create = async () => {
    setError(null);
    if (!name.trim()) return setError("Organization name is required");
    setSaving(true);
    try {
      const res = await apiClient.post("/api/flagpilot/orgs", { name: name.trim() });
      switchTo(res.data._id);
    } catch (err: any) {
      setError(err?.response?.data?.error || "Failed to create organization");
      setSaving(false);
    }
  };

  return (
    <div className="mb-4">
      <label className="block">
        <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Organization</span>
        <select
          className="mt-1 block w-full rounded border bg-white px-2 py-1 text-sm"
          value={creating ? NEW_ORG : current._id}
          onChange={(e) => onChange(e.target.value)}
        >
          {orgs.map((org) => (
            <option key={org._id} value={org._id}>
              {org.name}
              {org.isPersonal ? " (personal)" : ""}
            </option>
          ))}
          <option value={NEW_ORG}>+ New organization…</option>
        </select>
      </label>

      {creating && (
        <div className="mt-2 space-y-2 rounded border bg-white p-2">
          <label className="block">
            <span className="text-xs text-gray-600">Organization name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 block w-full rounded border px-2 py-1 text-sm"
            />
          </label>
          {error && <div className="text-xs text-red-600">{error}</div>}
          <div className="flex justify-end gap-2">
            <button className="px-2 py-1 text-sm" onClick={() => setCreating(false)} disabled={saving}>
              Cancel
            </button>
            <button className="rounded bg-blue-600 px-2 py-1 text-sm text-white" onClick={create} disabled={saving}>
              {saving ? "Creating…" : "Create"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
