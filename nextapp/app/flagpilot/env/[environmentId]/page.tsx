"use client";
import React, { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import apiClient from "../../../lib/api-client";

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
  status: "active" | "paused" | "archived";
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
      <div className="border rounded p-4">
        <h1 className="text-2xl font-bold">FLAG: {flag.key}</h1>
        <div className="text-sm text-gray-600 mt-1">Status: {flag.status}</div>
        {flag.description && <div className="text-sm mt-2">{flag.description}</div>}
        <div className="mt-3 text-sm">
          AUTO-DETECTED GOALS: {flag.trackedGoals?.length ? flag.trackedGoals.join(", ") : "None yet"}
        </div>
        {flag.targetingRules && flag.targetingRules.length > 0 && (
          <div className="mt-2 text-sm bg-blue-50 border border-blue-100 p-2 rounded">
            <span className="font-semibold text-blue-900">Audience Targeting Rules:</span>
            <ul className="list-disc list-inside mt-1 text-xs text-blue-800 space-y-0.5">
              {flag.targetingRules.map((rule, idx) => (
                <li key={idx}>
                  <code className="font-mono bg-blue-100 px-1 py-0.5 rounded">{rule.attributeKey}</code> {rule.operator} <code className="font-mono bg-blue-100 px-1 py-0.5 rounded">{rule.attributeValue}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <span className="bg-gray-100 text-gray-700 px-2 py-1 rounded font-medium">
            Threshold: {flag.minImpressionsBeforeOptimization} impressions &amp; {flag.minConversionsBeforeOptimization ?? 10} conversions
          </span>
          {flag.minRuntimeDaysBeforeOptimization ? (
            <span
              className={`px-2 py-1 rounded font-medium ${
                elapsedDays >= flag.minRuntimeDaysBeforeOptimization
                  ? "bg-green-100 text-green-800"
                  : "bg-amber-100 text-amber-800"
              }`}
            >
              Seasonality Gate: {elapsedDays} / {flag.minRuntimeDaysBeforeOptimization} days elapsed
            </span>
          ) : null}
          <span
            className={`px-2 py-1 rounded font-medium ${
              elapsedDays >= 7 ? "bg-green-100 text-green-800" : "bg-blue-100 text-blue-800"
            }`}
          >
            {elapsedDays >= 7 ? "✓ Full 7-day weekly cycle covered" : `Running for ${elapsedDays} day(s)`}
          </span>
        </div>
      </div>

      <div className="border rounded p-4">
        <h2 className="font-semibold mb-3">Traffic Distribution (Thompson Sampling)</h2>
        <div className="space-y-2">
          {flag.variants.map((variant) => (
            <div key={variant.key}>
              <div className="flex justify-between text-sm mb-1">
                <span>{variant.key}</span>
                <span>{toPercent(variant.currentWeight)}</span>
              </div>
              <div className="h-2 bg-gray-200 rounded">
                <div
                  className="h-2 bg-blue-600 rounded"
                  style={{ width: `${Math.max(2, variant.currentWeight * 100)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="border rounded p-4">
        <h2 className="font-semibold mb-3">Variant Performance</h2>
        <table className="w-full table-auto text-sm">
          <thead>
            <tr>
              <th className="text-left p-2">Variant</th>
              <th className="p-2">Impressions</th>
              <th className="p-2">Conversions</th>
              <th className="p-2">Conv Rate</th>
              <th className="p-2">Traffic Split</th>
            </tr>
          </thead>
          <tbody>
            {flag.variants.map((variant) => {
              const convRate = variant.impressions > 0 ? variant.conversions / variant.impressions : 0;
              return (
                <tr key={variant.key} className="border-t">
                  <td className="p-2">{variant.key}</td>
                  <td className="p-2 text-center">{variant.impressions.toLocaleString()}</td>
                  <td className="p-2 text-center">{variant.conversions.toLocaleString()}</td>
                  <td className="p-2 text-center">{toPercent(convRate)}</td>
                  <td className="p-2 text-center">{toPercent(variant.currentWeight)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="text-xs text-gray-500 mt-3">Total impressions: {totalImpressions.toLocaleString()}</div>
      </div>
    </div>
  );
}
