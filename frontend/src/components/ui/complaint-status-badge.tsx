"use client";

import React from "react";
import { CheckCircle2, Clock } from "lucide-react";
import type { ComplaintItem } from "@/lib/store";

export function ComplaintStatusBadge({ status }: { status: ComplaintItem["status"] }) {
  switch (status) {
    case "OPEN":
      return (
        <span
          role="status"
          aria-label="Open complaint"
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-danger-bg text-danger border border-red-200"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" aria-hidden="true" /> Open
        </span>
      );
    case "UNDER_INVESTIGATION":
      return (
        <span
          role="status"
          aria-label="Under investigation"
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-warning-bg text-warning-text border border-amber-200"
        >
          <Clock className="w-3 h-3 text-amber-600" aria-hidden="true" /> Investigating
        </span>
      );
    case "RESOLVED":
      return (
        <span
          role="status"
          aria-label="Resolved complaint"
          className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-success-bg text-success-text border border-emerald-200"
        >
          <CheckCircle2 className="w-3 h-3 text-emerald-600" aria-hidden="true" /> Resolved
        </span>
      );
    case "REJECTED":
      return (
        <span
          role="status"
          aria-label="Rejected complaint"
          className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200"
        >
          Rejected
        </span>
      );
  }
}
