"use client";

import { useEffect, useState } from "react";
import { parse, parseISO, isValid, format } from "date-fns";
import type { ComplaintItem, LeaveRequest, AuditLogEntry } from "@/lib/store";

export const UI_STRINGS = {
  EMPTY_VALUE: "—",
  ADMIN_APPLIED_AT: "Just now (Admin)",
  DECISION_RECORDED: "Decision Recorded",
  DEFAULT_CHECKIN_TIME: "09:00 AM",
  DEFAULT_CHECKOUT_TIME: "19:00",
  UNASSIGNED: "Unassigned",
} as const;

const KNOWN_DATE_FORMATS = [
  "MMM d, yyyy 'at' hh:mm a",
  "MMM dd, yyyy 'at' hh:mm a",
  "MMM d, yyyy, hh:mm a",
  "MMM dd, yyyy, hh:mm a",
  "MMM d, yyyy",
  "MMM dd, yyyy",
  "yyyy-MM-dd",
  "dd/MM/yyyy",
];

/**
 * Deterministically parses CRM date strings using date-fns without browser locale ambiguity.
 */
export function parseCRMDate(dateStr?: string | null): Date | null {
  if (!dateStr) return null;
  const raw = String(dateStr).trim();
  if (!raw || raw === UI_STRINGS.EMPTY_VALUE) return null;

  // 1. ISO date/datetime
  const iso = parseISO(raw);
  if (isValid(iso)) return iso;

  // 2. Numeric epoch timestamp embedded in ID or string
  if (/^\d{10,13}$/.test(raw)) {
    const num = parseInt(raw, 10);
    const d = new Date(num < 1e12 ? num * 1000 : num);
    if (isValid(d)) return d;
  }

  // 3. Explicit known CRM formats
  const normalized = raw.replace(/\s+/g, " ");
  for (const fmt of KNOWN_DATE_FORMATS) {
    const parsed = parse(normalized, fmt, new Date());
    if (isValid(parsed)) return parsed;
  }

  // 4. Last-resort Date fallback
  const fallback = new Date(normalized.replace(/\s+at\s+/i, ", "));
  return isValid(fallback) ? fallback : null;
}

/**
 * Extracts timestamp in ms from an entity id prefix (e.g. lv-1795...) or date strings.
 */
export function getSortableTimestamp(
  id?: string | null,
  prefix?: string,
  ...dateCandidates: Array<string | null | undefined>
): number {
  if (id && typeof id === "string" && (!prefix || id.startsWith(prefix))) {
    const digits = id.replace(/\D/g, "");
    if (digits.length >= 10) {
      const num = parseInt(digits, 10);
      if (num > 1000000000) return num < 1e12 ? num * 1000 : num;
    }
  }
  for (const candidate of dateCandidates) {
    const parsed = parseCRMDate(candidate);
    if (parsed) return parsed.getTime();
  }
  return 0;
}

/**
 * Formats a Date or CRM date string deterministically using en-US locale rules.
 */
export function formatCRMDate(dateInput?: Date | string | null, pattern = "MMM dd, yyyy"): string {
  if (!dateInput) return UI_STRINGS.EMPTY_VALUE;
  const d = dateInput instanceof Date ? dateInput : parseCRMDate(dateInput);
  if (!d || !isValid(d)) return String(dateInput);
  return format(d, pattern);
}

/**
 * Formats leave period enums consistently across views.
 */
export function formatLeavePeriod(period?: string | null): string {
  const val = String(period || "FULL_DAY").trim();
  switch (val) {
    case "FULL_DAY":
      return "Full Day";
    case "FIRST_HALF":
      return "First Half";
    case "SECOND_HALF":
      return "Second Half";
    default:
      return val.replace(/_/g, " ");
  }
}

export interface NumericValidationResult {
  valid: boolean;
  value: number;
  error?: string;
}

/**
 * Validates numeric settings inputs to prevent NaN or out-of-range corruption.
 */
export function validateSettingsNumber(
  rawValue: string | number,
  min: number,
  max: number,
  fieldLabel: string,
  allowFloat = false
): NumericValidationResult {
  const str = String(rawValue).trim();
  if (!str) {
    return { valid: false, value: min, error: `${fieldLabel} is required.` };
  }
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    return {
      valid: false,
      value: min,
      error: `${fieldLabel} must be a valid number (no letters or units like "10h").`,
    };
  }
  const parsed = allowFloat ? parseFloat(str) : parseInt(str, 10);
  if (isNaN(parsed) || !isFinite(parsed)) {
    return { valid: false, value: min, error: `${fieldLabel} is not a valid number.` };
  }
  if (parsed < min || parsed > max) {
    return {
      valid: false,
      value: parsed,
      error: `${fieldLabel} must be between ${min} and ${max}.`,
    };
  }
  return { valid: true, value: parsed };
}

/**
 * Debounces rapidly changing values (e.g., search queries or text inputs).
 */
export function useDebounce<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export function filterComplaintsList(
  complaints: ComplaintItem[],
  statusFilter: string,
  rawQuery: string
): ComplaintItem[] {
  const q = rawQuery.trim().toLowerCase();
  return (complaints || []).filter((c) => {
    if (!c) return false;
    if (statusFilter !== "ALL" && c.status !== statusFilter) return false;
    if (q) {
      const match =
        (c.subject || "").toLowerCase().includes(q) ||
        (c.raisedBy || "").toLowerCase().includes(q) ||
        (c.category || "").toLowerCase().includes(q) ||
        (c.description || "").toLowerCase().includes(q) ||
        (c.employeeCode || "").toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
}

export function filterAndSortLeaves(
  leaves: LeaveRequest[],
  statusFilter: string,
  deptFilter: string,
  rawQuery: string
): LeaveRequest[] {
  const q = rawQuery.trim().toLowerCase();
  const sorted = [...(leaves || [])].sort(
    (a, b) =>
      getSortableTimestamp(b?.id, "lv-", b?.startDate, b?.appliedAt) -
      getSortableTimestamp(a?.id, "lv-", a?.startDate, a?.appliedAt)
  );

  return sorted.filter((l) => {
    if (!l) return false;
    if (statusFilter !== "ALL" && l.status !== statusFilter) return false;
    if (deptFilter !== "ALL" && (l.department || "").toLowerCase() !== deptFilter.toLowerCase()) {
      return false;
    }
    if (q) {
      const match =
        (l.employeeName || "").toLowerCase().includes(q) ||
        (l.employeeCode || "").toLowerCase().includes(q) ||
        (l.reason || "").toLowerCase().includes(q) ||
        (l.department || "").toLowerCase().includes(q) ||
        (l.leaveType || "").toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
}

export function filterAuditLogs(
  logs: AuditLogEntry[],
  category: string,
  rawQuery: string,
  dateFrom?: string,
  dateTo?: string
): AuditLogEntry[] {
  const q = rawQuery.trim().toLowerCase();
  const cat = (category || "ALL").trim().toUpperCase();
  const fromTs = dateFrom ? new Date(`${dateFrom}T00:00:00`).getTime() : null;
  const toTs = dateTo ? new Date(`${dateTo}T23:59:59.999`).getTime() : null;

  const sorted = [...(logs || [])].sort(
    (a, b) =>
      getSortableTimestamp(b?.id, "aud-", b?.createdAt, b?.timestamp) -
      getSortableTimestamp(a?.id, "aud-", a?.createdAt, a?.timestamp)
  );

  return sorted.filter((item) => {
    if (!item) return false;
    if (cat !== "ALL" && (item.category || "").toUpperCase() !== cat) return false;

    if (fromTs || toTs) {
      const parsed = parseCRMDate(item.createdAt || item.timestamp);
      const ts = parsed ? parsed.getTime() : 0;
      if (fromTs && (!ts || ts < fromTs)) return false;
      if (toTs && (!ts || ts > toTs)) return false;
    }

    if (q) {
      const match =
        (item.actor || "").toLowerCase().includes(q) ||
        (item.category || "").toLowerCase().includes(q) ||
        (item.action || "").toLowerCase().includes(q) ||
        (item.entity || "").toLowerCase().includes(q) ||
        (item.details || "").toLowerCase().includes(q) ||
        (item.ip || "").toLowerCase().includes(q);
      if (!match) return false;
    }
    return true;
  });
}
