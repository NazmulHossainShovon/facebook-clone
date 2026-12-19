"use client";
import React, { useCallback, useEffect, useState } from "react";
import apiClient from "../../app/lib/api-client";
import CreateEnvironmentModal from "./CreateEnvironmentModal";
import NewKeyNotice from "./NewKeyNotice";
import { roleAtLeast, useFlagpilotOrgs } from "./useFlagpilotOrgs";

type Environment = {
  _id: string;
  name: string;
  isProduction: boolean;
  keyPrefix: string | null;
};

/** A project's environments and their SDK keys (shown in full only once, when issued). */
export default function EnvironmentsPanel({ projectId }: { projectId: string }) {
  const { role } = useFlagpilotOrgs();
  const canManage = roleAtLeast(role, "admin");
  const [environments, setEnvironments] = useState<Environment[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [newKey, setNewKey] = useState<{ label: string; apiKey: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(`/api/flagpilot/projects/${projectId}/environments`);
      setEnvironments(Array.isArray(res.data) ? res.data : []);
    } catch {
      setError("Failed to load environments");
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  const rotate = async (env: Environment) => {
    if (!window.confirm(`Rotate the ${env.name} key? The current key stops working immediately.`)) return;
    setError(null);
    try {
      const res = await apiClient.post(`/api/flagpilot/environments/${env._id}/rotate-key`);
      setNewKey({ label: `New ${env.name} SDK key`, apiKey: res.data.apiKey });
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.error || "Failed to rotate key");
    }
  };

  const remove = async (env: Environment) => {
    if (!window.confirm(`Delete the ${env.name} environment? Its key stops working immediately.`)) return;
    setError(null);
    try {
      await apiClient.delete(`/api/flagpilot/environments/${env._id}`);
      await load();
    } catch (err: any) {
      setError(err?.response?.data?.error || "Failed to delete environment");
    }
  };

  return (
    <section className="border rounded p-3 mb-4 bg-gray-50">
      <div className="flex items-center justify-between mb-2">
        <div>
          <h2 className="font-semibold">Environments</h2>
          <p className="text-xs text-gray-600">
            Each environment has its own SDK key (send it as x-api-key). Only production traffic counts toward experiment results.
          </p>
        </div>
        {canManage && (
          <button className="px-2 py-1 border rounded bg-white text-sm shrink-0" onClick={() => setShowCreate(true)}>
            Add environment
          </button>
        )}
      </div>

      {newKey && <NewKeyNotice label={newKey.label} apiKey={newKey.apiKey} onDismiss={() => setNewKey(null)} />}
      {error && (
        <div role="alert" className="text-sm text-red-600 mb-2">
          {error}
        </div>
      )}

      <ul className="divide-y bg-white border rounded">
        {environments.map((env) => (
          <li key={env._id} className="flex flex-col gap-2 p-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <span className="font-medium">{env.name}</span>
              {env.isProduction && (
                <span className="ml-2 text-[11px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold uppercase">
                  Production
                </span>
              )}
              <div className="font-mono text-xs text-gray-600">{env.keyPrefix ? `${env.keyPrefix}…` : "No active key"}</div>
            </div>
            {canManage && (
              <div className="flex gap-2">
                <button className="px-2 py-1 border rounded text-sm" onClick={() => rotate(env)}>
                  Rotate key
                </button>
                {environments.length > 1 && (
                  <button className="px-2 py-1 border rounded text-sm" onClick={() => remove(env)}>
                    Delete
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      <CreateEnvironmentModal
        open={showCreate}
        projectId={projectId}
        onClose={() => setShowCreate(false)}
        onCreated={(env) => {
          if (env?.apiKey) setNewKey({ label: `${env.name} SDK key`, apiKey: env.apiKey });
          load();
        }}
      />
    </section>
  );
}
