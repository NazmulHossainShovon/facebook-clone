"use client";

// PageBot's building blocks. Sizes follow phone guidelines: text at least 14 px (body 16 px), and buttons
// and fields at least 44 px tall so a thumb hits them.

import React from "react";

type Variant = "primary" | "secondary" | "danger" | "ghost";
const variants: Record<Variant, string> = {
  primary: "bg-blue-600 text-white hover:bg-blue-700 active:bg-blue-800",
  secondary: "border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 active:bg-gray-100",
  danger: "bg-red-600 text-white hover:bg-red-700 active:bg-red-800",
  ghost: "text-gray-700 hover:bg-gray-100 active:bg-gray-200",
};

/** Class names for a button (also usable on a <label> or <a>). */
export function buttonClass(variant: Variant = "primary", size: "md" | "sm" = "md"): string {
  const sizing = size === "md" ? "min-h-11 px-4 text-base" : "min-h-9 px-3 text-sm";
  return `inline-flex items-center justify-center gap-2 rounded-lg font-medium transition duration-150 active:scale-[0.97] disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${sizing} ${variants[variant]}`;
}

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "md" | "sm" }) {
  return <button {...props} className={`${buttonClass(variant, size)} ${className}`} />;
}

export function Card({ className = "", ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={`rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5 ${className}`} />;
}

type Tone = "info" | "success" | "warning" | "error";
const tones: Record<Tone, string> = {
  info: "border-blue-200 bg-blue-50 text-blue-900",
  success: "border-green-200 bg-green-50 text-green-900",
  warning: "border-amber-200 bg-amber-50 text-amber-900",
  error: "border-red-200 bg-red-50 text-red-800",
};

/** A message on the page: errors to act on, warnings, explanations. */
export function Notice({ tone = "info", className = "", children }: { tone?: Tone; className?: string; children: React.ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`pb-appear rounded-lg border p-3 text-sm md:text-base [overflow-wrap:anywhere] ${tones[tone]} ${className}`}>
      {children}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3 md:mb-6">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold text-gray-900 [overflow-wrap:anywhere]">{title}</h1>
        {description ? <p className="mt-1 text-sm text-gray-600 md:text-base">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

/** What an empty list shows: what goes here, and the first thing to do. */
export function EmptyState({ icon, title, body, action }: { icon?: string; title: string; body?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="pb-fade flex flex-col items-center rounded-xl border border-dashed border-gray-300 px-4 py-10 text-center">
      {icon ? <div className="mb-2 text-4xl" aria-hidden>{icon}</div> : null}
      <div className="text-base font-semibold text-gray-900">{title}</div>
      {body ? <p className="mt-1 max-w-sm text-sm text-gray-600">{body}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** Grey shapes while a list loads, so the page doesn't jump when it arrives. */
export function Skeleton({ rows = 3, className = "h-20" }: { rows?: number; className?: string }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`animate-pulse rounded-xl bg-gray-100 ${className}`} />
      ))}
    </div>
  );
}
