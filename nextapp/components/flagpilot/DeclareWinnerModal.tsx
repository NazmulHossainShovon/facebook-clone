"use client";
import React, { useState } from "react";
import apiClient from "../../app/lib/api-client";

type Variant = {
  key: string;
  value: unknown;
  impressions: number;
  conversions: number;
  currentWeight: number;
};

type Flag = {
  _id: string;
  key: string;
  variants: Variant[];
};

export default function DeclareWinnerModal({
  open,
  flag,
  onClose,
  onDeclared,
}: {
  open: boolean;
  flag: Flag;
  onClose: () => void;
  onDeclared: (updatedFlag: any) => void;
}) {
  const [selectedVariantKey, setSelectedVariantKey] = useState<string>(
    flag.variants[0]?.key || ""
  );
  const [rolloutStrategy, setRolloutStrategy] = useState<"all" | "preserve_existing">("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleConfirm = async () => {
    if (!selectedVariantKey) {
      setError("Please select a winning variant");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await apiClient.post(`/api/flagpilot/flags/${flag._id}/declare-winner`, {
        winningVariantKey: selectedVariantKey,
        rolloutStrategy,
      });

      onDeclared(res.data);
      onClose();
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || "Failed to declare winner";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
        <div>
          <h3 className="text-xl font-bold text-gray-900">Declare Experiment Winner</h3>
          <p className="text-sm text-gray-500 mt-1">
            End the experiment and roll out your chosen variant to production traffic.
          </p>
        </div>

        {/* Variant Selection Section */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-gray-500">
            1. Select Winning Variant
          </label>
          <div className="space-y-2">
            {flag.variants.map((v) => {
              const isSelected = selectedVariantKey === v.key;
              const convRate = v.impressions > 0 ? ((v.conversions / v.impressions) * 100).toFixed(1) : "0.0";

              return (
                <div
                  key={v.key}
                  onClick={() => setSelectedVariantKey(v.key)}
                  className={`p-3 border rounded-xl cursor-pointer transition flex items-center justify-between ${
                    isSelected
                      ? "border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/20"
                      : "border-gray-200 hover:border-gray-300 bg-white"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <input
                      type="radio"
                      name="winningVariant"
                      value={v.key}
                      checked={isSelected}
                      onChange={() => setSelectedVariantKey(v.key)}
                      className="h-4 w-4 text-blue-600 focus:ring-blue-500"
                    />
                    <div>
                      <div className="font-bold text-sm text-gray-900">{v.key}</div>
                      <div className="text-xs text-gray-500 font-mono truncate max-w-[200px]">
                        {typeof v.value === "object" ? JSON.stringify(v.value) : String(v.value)}
                      </div>
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="text-sm font-bold text-gray-900">{convRate}%</div>
                    <div className="text-[11px] text-gray-500">
                      {v.conversions} / {v.impressions} conv
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Rollout Options Section */}
        <div className="space-y-2">
          <label className="block text-xs font-semibold uppercase tracking-wider text-gray-500">
            2. Choose Rollout Strategy
          </label>

          <div className="space-y-2.5">
            {/* Option 1: Show winner to everyone */}
            <div
              onClick={() => setRolloutStrategy("all")}
              className={`p-3.5 border rounded-xl cursor-pointer transition ${
                rolloutStrategy === "all"
                  ? "border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/20"
                  : "border-gray-200 hover:border-gray-300 bg-white"
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="rolloutStrategy"
                  value="all"
                  checked={rolloutStrategy === "all"}
                  onChange={() => setRolloutStrategy("all")}
                  className="mt-0.5 h-4 w-4 text-blue-600 focus:ring-blue-500"
                />
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-gray-900">Show winner to everyone</span>
                    <span className="text-[10px] bg-blue-100 text-blue-800 font-semibold px-2 py-0.5 rounded-full">
                      Recommended
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 mt-0.5">
                    All visitors (both returning and new) immediately receive the winning variant.
                  </p>
                </div>
              </div>
            </div>

            {/* Option 2: Keep existing assignments */}
            <div
              onClick={() => setRolloutStrategy("preserve_existing")}
              className={`p-3.5 border rounded-xl cursor-pointer transition ${
                rolloutStrategy === "preserve_existing"
                  ? "border-blue-600 bg-blue-50/50 ring-2 ring-blue-500/20"
                  : "border-gray-200 hover:border-gray-300 bg-white"
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="rolloutStrategy"
                  value="preserve_existing"
                  checked={rolloutStrategy === "preserve_existing"}
                  onChange={() => setRolloutStrategy("preserve_existing")}
                  className="mt-0.5 h-4 w-4 text-blue-600 focus:ring-blue-500"
                />
                <div>
                  <span className="font-bold text-sm text-gray-900">Keep existing assignments</span>
                  <p className="text-xs text-gray-600 mt-0.5">
                    Existing users keep their previously assigned variant. Only new visitors receive the winning variant.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Explanatory Safety Warning */}
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-xs text-gray-600 space-y-1">
          <div className="font-semibold text-gray-800">What happens when you confirm:</div>
          <ul className="list-disc list-inside space-y-0.5">
            <li>Auto-optimization is stopped and traffic weights are frozen.</li>
            <li>The experiment status is marked as <strong>Completed</strong>.</li>
            <li>Historical metrics and delayed conversion attribution remain intact.</li>
          </ul>
        </div>

        {error && <div className="text-xs font-semibold text-red-600">{error}</div>}

        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 border rounded-xl text-sm font-semibold hover:bg-gray-50 transition"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={loading}
            className="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-xl text-sm font-semibold transition disabled:opacity-50"
          >
            {loading ? "Finalizing..." : "Confirm & Rollout Winner"}
          </button>
        </div>
      </div>
    </div>
  );
}
