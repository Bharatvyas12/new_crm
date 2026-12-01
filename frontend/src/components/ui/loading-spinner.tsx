"use client";

import React from "react";
import { Loader2 } from "lucide-react";

export function LoadingSpinner({
  label = "Syncing with cloud...",
  inline = false,
}: {
  label?: string;
  inline?: boolean;
}) {
  if (inline) {
    return (
      <span
        role="status"
        aria-label={label}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  return (
    <div
      role="status"
      aria-label={label}
      className="flex items-center justify-center gap-2 py-2.5 px-4 bg-blue-50/80 border border-blue-200/80 rounded-2xl text-xs font-semibold text-primary"
    >
      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
