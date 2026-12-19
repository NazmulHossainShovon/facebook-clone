"use client";
import React, { useEffect, useState } from "react";
import apiClient from "../../app/lib/api-client";

type VariantInput = {
  key: string;
  value: string;
};

type GoalSettingInput = {
  eventName: string;
  type: "unique" | "repeatable";
};

type TargetingRuleInput = {
  attributeKey: string;
  operator: "equals" | "not_equals" | "contains" | "in";
  attributeValue: string;
};

type Flag = {
  _id?: string;
  key: string;
  description?: string;
  status: "active" | "paused" | "archived" | "completed";
  minImpressionsBeforeOptimization: number;
  minConversionsBeforeOptimization?: number;
  minRuntimeDaysBeforeOptimization?: number;
  maxRepeatableConversionsPerUserPerHour?: number;
  variants: { key: string; value: unknown }[];
  trackedGoals?: string[];
  goalSettings?: GoalSettingInput[];
  targetingRules?: TargetingRuleInput[];
};

function slugify(s: string) {
  return s
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
}

function parseVariantValue(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return "";

  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

function stringifyVariantValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

export default function FlagModal({
  open,
  projectId,
  flag,
  onClose,
  onSaved,
}: {
  open: boolean;
  projectId: string;
  flag?: Flag | null;
  onClose: () => void;
  onSaved: (f: unknown) => void;
}) {
  const [displayName, setDisplayName] = useState("");
  const [key, setKey] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"active" | "paused" | "archived" | "completed">("active");
  const [minImpressionsBeforeOptimization, setMinImpressionsBeforeOptimization] = useState(100);
  const [minConversionsBeforeOptimization, setMinConversionsBeforeOptimization] = useState(10);
  const [minRuntimeDaysBeforeOptimization, setMinRuntimeDaysBeforeOptimization] = useState(0);
  const [maxRepeatableConversionsPerUserPerHour, setMaxRepeatableConversionsPerUserPerHour] = useState(10);
  const [variants, setVariants] = useState<VariantInput[]>([
    { key: "control", value: "false" },
    { key: "variant_b", value: "true" },
  ]);
  const [goalSettings, setGoalSettings] = useState<GoalSettingInput[]>([]);
  const [targetingRules, setTargetingRules] = useState<TargetingRuleInput[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (flag) {
      setDisplayName(flag.key.replace(/_/g, " "));
      setKey(flag.key || "");
      setDescription(flag.description || "");
      setStatus(flag.status || "active");
      setMinImpressionsBeforeOptimization(flag.minImpressionsBeforeOptimization || 100);
      setMinConversionsBeforeOptimization(
        flag.minConversionsBeforeOptimization !== undefined ? flag.minConversionsBeforeOptimization : 10
      );
      setMinRuntimeDaysBeforeOptimization(flag.minRuntimeDaysBeforeOptimization || 0);
      setMaxRepeatableConversionsPerUserPerHour(flag.maxRepeatableConversionsPerUserPerHour ?? 10);
      setVariants(
        (flag.variants || []).map((variant) => ({
          key: variant.key,
          value: stringifyVariantValue(variant.value),
        }))
      );

      // Merge trackedGoals and existing goalSettings
      const existingSettings = flag.goalSettings || [];
      const trackedGoals = flag.trackedGoals || [];
      const mergedSettings = [...existingSettings];

      for (const goalName of trackedGoals) {
        if (!mergedSettings.some((s) => s.eventName === goalName)) {
          mergedSettings.push({ eventName: goalName, type: "unique" });
        }
      }
      setGoalSettings(mergedSettings);
      setTargetingRules(flag.targetingRules || []);
      return;
    }

    setDisplayName("");
    setKey("");
    setDescription("");
    setStatus("active");
    setMinImpressionsBeforeOptimization(100);
    setMinConversionsBeforeOptimization(10);
    setMinRuntimeDaysBeforeOptimization(0);
    setMaxRepeatableConversionsPerUserPerHour(10);
    setVariants([
      { key: "control", value: "false" },
      { key: "variant_b", value: "true" },
    ]);
    setGoalSettings([]);
    setTargetingRules([]);
  }, [flag, open]);

  if (!open) return null;

  const updateVariant = (idx: number, patch: Partial<VariantInput>) => {
    setVariants((current) =>
      current.map((variant, currentIdx) => {
        if (currentIdx !== idx) return variant;
        return { ...variant, ...patch };
      })
    );
  };

  const addVariant = () => {
    setVariants((current) => [
      ...current,
      { key: `variant_${current.length + 1}`, value: "" },
    ]);
  };

  const removeVariant = (idx: number) => {
    setVariants((current) => current.filter((_, currentIdx) => currentIdx !== idx));
  };

  const addGoalSetting = () => {
    setGoalSettings((current) => [
      ...current,
      { eventName: "", type: "unique" },
    ]);
  };

  const updateGoalSetting = (idx: number, patch: Partial<GoalSettingInput>) => {
    setGoalSettings((current) =>
      current.map((gs, currentIdx) => {
        if (currentIdx !== idx) return gs;
        return { ...gs, ...patch };
      })
    );
  };

  const removeGoalSetting = (idx: number) => {
    setGoalSettings((current) => current.filter((_, currentIdx) => currentIdx !== idx));
  };

  const addTargetingRule = () => {
    setTargetingRules((current) => [
      ...current,
      { attributeKey: "", operator: "equals", attributeValue: "" },
    ]);
  };

  const updateTargetingRule = (idx: number, patch: Partial<TargetingRuleInput>) => {
    setTargetingRules((current) =>
      current.map((rule, currentIdx) => {
        if (currentIdx !== idx) return rule;
        return { ...rule, ...patch };
      })
    );
  };

  const removeTargetingRule = (idx: number) => {
    setTargetingRules((current) => current.filter((_, currentIdx) => currentIdx !== idx));
  };

  const save = async () => {
    setError(null);

    if (!projectId) {
      setError("Project ID is missing");
      return;
    }

    if (!key.trim()) {
      setError("Flag key is required");
      return;
    }

    if (variants.length < 2) {
      setError("At least two variants are required");
      return;
    }

    const normalizedVariants = variants.map((variant) => ({
      key: variant.key.trim(),
      value: parseVariantValue(variant.value),
    }));

    if (normalizedVariants.some((variant) => !variant.key)) {
      setError("Each variant needs a key");
      return;
    }

    const variantKeys = normalizedVariants.map((v) => v.key);
    if (new Set(variantKeys).size !== variantKeys.length) {
      setError("Variant keys must be unique");
      return;
    }

    // Validate and filter goalSettings
    const filteredGoalSettings = goalSettings
      .map((gs) => ({ eventName: (gs.eventName || "").trim(), type: gs.type }))
      .filter((gs) => gs.eventName !== "");

    const goalNames = filteredGoalSettings.map((gs) => gs.eventName);
    if (new Set(goalNames).size !== goalNames.length) {
      setError("Goal event names must be unique");
      return;
    }

    // Filter valid targeting rules
    const filteredTargetingRules = targetingRules
      .map((r) => ({
        attributeKey: (r.attributeKey || "").trim(),
        operator: r.operator,
        attributeValue: (r.attributeValue || "").trim(),
      }))
      .filter((r) => r.attributeKey !== "" && r.attributeValue !== "");

    setLoading(true);

    try {
      const payload = {
        projectId,
        key,
        description: description || undefined,
        status,
        minImpressionsBeforeOptimization,
        minConversionsBeforeOptimization,
        minRuntimeDaysBeforeOptimization,
        maxRepeatableConversionsPerUserPerHour,
        variants: normalizedVariants,
        goalSettings: filteredGoalSettings,
        targetingRules: filteredTargetingRules,
      };

      let resData;
      if (flag && flag._id) {
        const response = await apiClient.put("/api/flagpilot/flags/" + flag._id, payload);
        resData = response.data;
      } else {
        const response = await apiClient.post("/api/flagpilot/flags", payload);
        resData = response.data;
      }

      onSaved(resData);
      onClose();
    } catch (err: any) {
      const errorMsg = err?.response?.data?.error || err?.message || "Failed to save flag";
      setError(errorMsg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30">
      <div className="bg-white rounded shadow p-6 w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <h3 className="text-lg font-bold mb-4">{flag ? "Edit Flag" : "Create Flag"}</h3>

        <label className="block mb-2">
          <div className="text-sm text-gray-600">Display name</div>
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="mt-1 block w-full border rounded px-2 py-1"
          />
        </label>

        <label className="block mb-2">
          <div className="text-sm text-gray-600">Flag key</div>
          <input
            value={key}
            onChange={(e) => setKey(slugify(e.target.value))}
            className="mt-1 block w-full border rounded px-2 py-1"
          />
        </label>

        <label className="block mb-2">
          <div className="text-sm text-gray-600">Description</div>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1 block w-full border rounded px-2 py-1"
            rows={3}
          />
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
          <label className="block">
            <div className="text-sm text-gray-600">Status</div>
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as "active" | "paused" | "archived" | "completed")}
              className="mt-1 block w-full border rounded px-2 py-1"
            >
              {flag?.status === "completed" ? (
                <>
                  <option value="completed">Completed</option>
                  <option value="archived">Archived</option>
                </>
              ) : (
                <>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="archived">Archived</option>
                </>
              )}
            </select>
          </label>

          <label className="block">
            <div className="text-sm text-gray-600">Min impressions</div>
            <input
              type="number"
              min={1}
              value={minImpressionsBeforeOptimization}
              onChange={(e) => setMinImpressionsBeforeOptimization(Number(e.target.value) || 100)}
              className="mt-1 block w-full border rounded px-2 py-1"
            />
          </label>

          <label className="block">
            <div className="text-sm text-gray-600">Min conversions</div>
            <input
              type="number"
              min={1}
              value={minConversionsBeforeOptimization}
              onChange={(e) => setMinConversionsBeforeOptimization(Number(e.target.value) || 10)}
              className="mt-1 block w-full border rounded px-2 py-1"
            />
          </label>

          <label className="block">
            <div className="text-sm text-gray-600">Min runtime (days)</div>
            <input
              type="number"
              min={0}
              value={minRuntimeDaysBeforeOptimization}
              onChange={(e) => setMinRuntimeDaysBeforeOptimization(Number(e.target.value) || 0)}
              placeholder="e.g. 7"
              className="mt-1 block w-full border rounded px-2 py-1"
            />
          </label>

          <label className="block">
            <div className="text-sm text-gray-600">Max repeatable conversions / user / hour</div>
            <input
              type="number"
              min={0}
              value={maxRepeatableConversionsPerUserPerHour}
              onChange={(e) => setMaxRepeatableConversionsPerUserPerHour(Math.max(0, Number(e.target.value) || 0))}
              placeholder="10 (0 = no cap)"
              className="mt-1 block w-full border rounded px-2 py-1"
            />
            <div className="text-xs text-gray-500 mt-0.5">Extra conversions are dropped. 0 = no cap.</div>
          </label>
        </div>

        {/* Audience Targeting Rules Section */}
        <div className="border rounded p-3 mb-3">
          <div className="flex items-center justify-between mb-1">
            <div className="font-semibold text-sm text-gray-700">Audience Targeting Rules (Optional)</div>
            <button
              type="button"
              className="px-2 py-1 text-xs border rounded hover:bg-gray-50 transition font-semibold"
              onClick={addTargetingRule}
            >
              Add Targeting Rule
            </button>
          </div>
          <p className="text-xs text-gray-500 mb-2">
            Only visitors matching these attribute conditions enter the experiment. Non-matching traffic automatically receives the default control.
          </p>

          {targetingRules.length === 0 ? (
            <div className="text-xs text-gray-400 py-1 italic">
              No targeting rules configured. All visitor traffic will participate in this experiment.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="hidden md:grid grid-cols-[2fr_2fr_3fr_auto] gap-2 text-xs font-semibold text-gray-500 mb-1">
                <div>Attribute Key</div>
                <div>Operator</div>
                <div>Target Value</div>
                <div></div>
              </div>

              {targetingRules.map((rule, idx) => (
                <div key={`rule-row-${idx}`} className="grid grid-cols-1 md:grid-cols-[2fr_2fr_3fr_auto] gap-2 items-center">
                  <input
                    value={rule.attributeKey}
                    onChange={(e) => updateTargetingRule(idx, { attributeKey: e.target.value })}
                    placeholder="e.g. source or country"
                    className="border rounded px-2 py-1 text-sm w-full font-mono"
                  />
                  <select
                    value={rule.operator}
                    onChange={(e) =>
                      updateTargetingRule(idx, {
                        operator: e.target.value as "equals" | "not_equals" | "contains" | "in",
                      })
                    }
                    className="border rounded px-2 py-1 text-sm w-full bg-white"
                  >
                    <option value="equals">equals</option>
                    <option value="not_equals">not equals</option>
                    <option value="contains">contains</option>
                    <option value="in">in (comma-separated)</option>
                  </select>
                  <input
                    value={rule.attributeValue}
                    onChange={(e) => updateTargetingRule(idx, { attributeValue: e.target.value })}
                    placeholder="e.g. google_ads or US,CA"
                    className="border rounded px-2 py-1 text-sm w-full font-mono"
                  />
                  <button
                    type="button"
                    className="px-2 py-1 text-xs border rounded hover:bg-red-50 text-red-600 transition font-semibold"
                    onClick={() => removeTargetingRule(idx)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Tracked Goal Counting Strategy Config Section */}
        <div className="border rounded p-3 mb-3">
          <div className="flex items-center justify-between mb-2">
            <div className="font-semibold text-sm text-gray-700">Tracked Goal Strategies</div>
            <button
              type="button"
              className="px-2 py-1 text-xs border rounded hover:bg-gray-50 transition font-semibold"
              onClick={addGoalSetting}
            >
              Add Goal Config
            </button>
          </div>

          {goalSettings.length === 0 ? (
            <div className="text-xs text-gray-500 py-1">
              No custom goal strategies defined. Discovered goals default to "unique" (count once per user).
            </div>
          ) : (
            <div className="space-y-2">
              <div className="hidden md:grid grid-cols-[3fr_2fr_auto] gap-2 text-xs font-semibold text-gray-500 mb-1">
                <div>Goal Event Name</div>
                <div>Counting Strategy</div>
                <div></div>
              </div>

              {goalSettings.map((gs, idx) => (
                <div key={`goal-row-${idx}`} className="grid grid-cols-1 md:grid-cols-[3fr_2fr_auto] gap-2 items-center">
                  <input
                    value={gs.eventName}
                    onChange={(e) => updateGoalSetting(idx, { eventName: e.target.value })}
                    placeholder="e.g. signup_completed or purchase"
                    className="border rounded px-2 py-1 text-sm w-full font-mono"
                  />
                  <select
                    value={gs.type}
                    onChange={(e) => updateGoalSetting(idx, { type: e.target.value as "unique" | "repeatable" })}
                    className="border rounded px-2 py-1 text-sm w-full bg-white"
                  >
                    <option value="unique">Unique (Count once)</option>
                    <option value="repeatable">Repeatable (Count every time)</option>
                  </select>
                  <button
                    type="button"
                    className="px-2 py-1 text-xs border rounded hover:bg-red-50 text-red-600 transition font-semibold"
                    onClick={() => removeGoalSetting(idx)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Variants Section */}
        <div className="border rounded p-3 mb-3">
          <div className="flex items-center justify-between mb-2">
            <div className="font-semibold text-sm text-gray-700">Variants</div>
            <button type="button" className="px-2 py-1 border rounded text-xs font-semibold hover:bg-gray-50" onClick={addVariant}>
              Add Variant
            </button>
          </div>

          <div className="hidden md:grid grid-cols-[1fr_2fr_auto] gap-2 text-xs font-semibold text-gray-500 mb-1">
            <div>Key</div>
            <div>Value</div>
            <div></div>
          </div>

          {variants.map((variant, idx) => (
            <div key={`variant-row-${idx}`} className="grid grid-cols-1 md:grid-cols-[1fr_2fr_auto] gap-2 mb-2">
              <input
                value={variant.key}
                onChange={(e) => updateVariant(idx, { key: slugify(e.target.value) })}
                placeholder="variant key"
                className="border rounded px-2 py-1 text-sm w-full font-mono"
              />
              <textarea
                value={variant.value}
                onChange={(e) => updateVariant(idx, { value: e.target.value })}
                placeholder='JSON or primitive, e.g. {"btnColor":"green"} or true'
                className="border rounded px-2 py-1 text-sm w-full"
                rows={2}
              />
              <button
                type="button"
                className="px-2 py-1 border rounded text-xs font-semibold disabled:opacity-50"
                onClick={() => removeVariant(idx)}
                disabled={variants.length <= 2}
              >
                Remove
              </button>
            </div>
          ))}
        </div>

        {error && <div className="text-red-600 mb-2 text-sm font-semibold">{error}</div>}

        <div className="flex justify-end gap-2">
          <button className="px-3 py-1 rounded text-sm font-semibold border hover:bg-gray-50" onClick={onClose} disabled={loading}>
            Cancel
          </button>
          <button className="bg-blue-600 text-white px-3 py-1 rounded text-sm font-semibold hover:bg-blue-700" onClick={save} disabled={loading}>
            {loading ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
