"use client";
import React, { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import apiClient from "../../../lib/api-client";
import DeclareWinnerModal from "../../../../components/flagpilot/DeclareWinnerModal";

type Variant = {
  key: string;
  value: unknown;
  impressions: number;
  conversions: number;
  currentWeight: number;
};

type TargetingRule = {
  attributeKey: string;
  operator: string;
  attributeValue: string;
};

type Flag = {
  _id: string;
  key: string;
  description?: string;
  status: "active" | "paused" | "archived" | "completed";
  winningVariantKey?: string;
  rolloutStrategy?: "all" | "preserve_existing";
  completedAt?: string;
  trackedGoals: string[];
  targetingRules?: TargetingRule[];
  minImpressionsBeforeOptimization: number;
  minConversionsBeforeOptimization?: number;
  minRuntimeDaysBeforeOptimization?: number;
  variants: Variant[];
  createdAt?: string;
};

function toPercent(num: number): string {
  return `${(num * 100).toFixed(1)}%`;
}

export default function FlagDetailPage() {
  const params = useParams() as { environmentId: string };
  const flagId = params.environmentId;

  const [flag, setFlag] = useState<Flag | null>(null);
  const [showWinnerModal, setShowWinnerModal] = useState(false);

  const load = async () => {
    try {
      const res = await apiClient.get("/api/flagpilot/flags/" + flagId);
      setFlag(res.data);
    } catch (err) {
      console.error("Failed to load flag details", err);
    }
  };

  useEffect(() => {
    load();
    const intervalId = setInterval(load, 10000);
    return () => clearInterval(intervalId);
  }, [flagId]);

  const totalImpressions = useMemo(() => {
    return (flag?.variants || []).reduce((sum, variant) => sum + variant.impressions, 0);
  }, [flag]);

  const elapsedDays = useMemo(() => {
    if (!flag?.createdAt) return 0;
    return Math.max(0, Math.floor((Date.now() - new Date(flag.createdAt).getTime()) / (1000 * 60 * 60 * 24)));
  }, [flag]);

  if (!flag) {
    return <div>Loading flag details...</div>;
  }

  return (
    <div className="space-y-6">
      {/* Flag Metadata Header Card */}
      <div className="border rounded-2xl p-5 bg-white shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-extrabold text-gray-900 font-mono">{flag.key}</h1>
              <span
                className={`text-xs font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full ${
                  flag.status === "completed"
                    ? "bg-emerald-100 text-emerald-800"
                    : flag.status === "active"
                    ? "bg-blue-100 text-blue-800"
                    : flag.status === "paused"
                    ? "bg-amber-100 text-amber-800"
                    : "bg-gray-100 text-gray-800"
                }`}
              >
                {flag.status}
              </span>
            </div>
            {flag.description && <p className="text-sm text-gray-600 mt-1">{flag.description}</p>}
          </div>

          {flag.status === "active" && (
            <button
              onClick={() => setShowWinnerModal(true)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs px-4 py-2 rounded-xl transition shadow-sm self-start sm:self-auto"
            >
              🏆 Declare Winner
            </button>
          )}
        </div>

        <div className="text-xs text-gray-600 font-medium">
          AUTO-DETECTED GOALS: {flag.trackedGoals?.length ? flag.trackedGoals.join(", ") : "None yet"}
        </div>

        {flag.targetingRules && flag.targetingRules.length > 0 && (
          <div className="text-sm bg-blue-50 border border-blue-100 p-3 rounded-xl">
            <span className="font-semibold text-xs text-blue-900 uppercase tracking-wide">
              Audience Targeting Rules:
            </span>
            <ul className="list-disc list-inside mt-1 text-xs text-blue-800 space-y-0.5">
              {flag.targetingRules.map((rule, idx) => (
                <li key={idx}>
                  <code className="font-mono bg-blue-100 px-1 py-0.5 rounded">{rule.attributeKey}</code>{" "}
                  {rule.operator}{" "}
                  <code className="font-mono bg-blue-100 px-1 py-0.5 rounded">{rule.attributeValue}</code>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap gap-2 text-xs pt-1">
          <span className="bg-gray-100 text-gray-700 px-2.5 py-1 rounded-lg font-medium">
            Threshold: {flag.minImpressionsBeforeOptimization} impressions &amp; {flag.minConversionsBeforeOptimization ?? 10} conversions
          </span>
          {flag.minRuntimeDaysBeforeOptimization ? (
            <span
              className={`px-2.5 py-1 rounded-lg font-medium ${
                elapsedDays >= flag.minRuntimeDaysBeforeOptimization
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-800"
              }`}
            >
              Seasonality Gate: {elapsedDays} / {flag.minRuntimeDaysBeforeOptimization} days elapsed
            </span>
          ) : null}
          <span
            className={`px-2.5 py-1 rounded-lg font-medium ${
              elapsedDays >= 7 ? "bg-emerald-100 text-emerald-800" : "bg-blue-100 text-blue-800"
            }`}
          >
            {elapsedDays >= 7 ? "✓ Full 7-day weekly cycle covered" : `Running for ${elapsedDays} day(s)`}
          </span>
        </div>
      </div>

      {/* Completed Experiment Summary Banner */}
      {flag.status === "completed" && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-6 space-y-4 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="h-3 w-3 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                Experiment Completed
              </span>
            </div>
            {flag.completedAt && (
              <span className="text-xs text-emerald-700 font-medium">
                Finalized {new Date(flag.completedAt).toLocaleDateString()}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white p-4 rounded-xl border border-emerald-100 shadow-sm">
              <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Winning Variant</div>
              <div className="text-2xl font-black text-emerald-700 mt-1 font-mono">
                {flag.winningVariantKey || "Variant A"}
              </div>
            </div>
            <div className="bg-white p-4 rounded-xl border border-emerald-100 shadow-sm">
              <div className="text-xs text-gray-500 font-semibold uppercase tracking-wider">Final Rollout</div>
              <div className="text-2xl font-black text-gray-900 mt-1">
                100% traffic
              </div>
            </div>
          </div>

          <div className="text-xs text-emerald-900 bg-white/60 border border-emerald-100 p-3 rounded-xl leading-relaxed">
            {flag.rolloutStrategy === "preserve_existing"
              ? "Existing users keep their original assigned variant. All new visitors receive the winning variant."
              : "All users (including returning visitors) have been switched to the winning variant."}
            {" Auto-optimization is stopped and live traffic weights are frozen. Historical metrics and delayed conversion attribution remain intact."}
          </div>
        </div>
      )}

      {/* Traffic Distribution Section */}
      <div className="border rounded-2xl p-5 bg-white shadow-sm">
        <h2 className="font-bold text-gray-900 mb-3">
          {flag.status === "completed" ? "Final Traffic Allocation" : "Traffic Distribution (Thompson Sampling)"}
        </h2>
        <div className="space-y-3">
          {flag.variants.map((variant) => (
            <div key={variant.key}>
              <div className="flex justify-between text-sm mb-1 font-medium">
                <span className="font-mono text-gray-800">{variant.key}</span>
                <span className="text-gray-600">{toPercent(variant.currentWeight)}</span>
              </div>
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    variant.key === flag.winningVariantKey ? "bg-emerald-600" : "bg-blue-600"
                  }`}
                  style={{ width: `${Math.max(2, variant.currentWeight * 100)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Historical Variant Performance Table */}
      <div className="border rounded-2xl p-5 bg-white shadow-sm">
        <h2 className="font-bold text-gray-900 mb-3">Historical Variant Performance</h2>
        <div className="overflow-x-auto">
          <table className="w-full table-auto text-sm">
            <thead>
              <tr className="border-b text-gray-500 text-xs uppercase tracking-wider">
                <th className="text-left p-2.5">Variant</th>
                <th className="p-2.5 text-center">Impressions</th>
                <th className="p-2.5 text-center">Conversions</th>
                <th className="p-2.5 text-center">Conv Rate</th>
                <th className="p-2.5 text-center">Traffic Split</th>
              </tr>
            </thead>
            <tbody>
              {flag.variants.map((variant) => {
                const convRate = variant.impressions > 0 ? variant.conversions / variant.impressions : 0;
                const isWinner = variant.key === flag.winningVariantKey;

                return (
                  <tr key={variant.key} className={`border-t ${isWinner ? "bg-emerald-50/50 font-semibold" : ""}`}>
                    <td className="p-2.5 font-mono text-gray-900">
                      {variant.key}
                      {isWinner && (
                        <span className="ml-2 text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">
                          Winner
                        </span>
                      )}
                    </td>
                    <td className="p-2.5 text-center">{variant.impressions.toLocaleString()}</td>
                    <td className="p-2.5 text-center">{variant.conversions.toLocaleString()}</td>
                    <td className="p-2.5 text-center">{toPercent(convRate)}</td>
                    <td className="p-2.5 text-center">{toPercent(variant.currentWeight)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="text-xs text-gray-500 mt-3">Total impressions: {totalImpressions.toLocaleString()}</div>
      </div>

      {/* Declare Winner Modal */}
      <DeclareWinnerModal
        open={showWinnerModal}
        flag={flag}
        onClose={() => setShowWinnerModal(false)}
        onDeclared={(updated) => setFlag(updated)}
      />
    </div>
  );
}
