"use client";

import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  History,
  ShieldCheck,
  Search,
  Download,
  RefreshCw,
  X,
  Eye,
  ChevronLeft,
  ChevronRight,
  Lock,
} from "lucide-react";
import {
  getCRMStore,
  subscribeToCRMStore,
  AuditLogEntry,
} from "@/lib/store";
import { pullStoreFromCloud } from "@/lib/syncEngine";
import { useLanguage } from "@/lib/i18n";
import { useToast } from "@/lib/providers/toast-provider";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { filterAuditLogs, useDebounce } from "@/lib/ui-utils";

const PAGE_SIZE = 20;

const AUDIT_CATEGORIES = [
  "ALL",
  "ORDER",
  "EMPLOYEE",
  "ATTENDANCE",
  "TASK",
  "LEAVE",
  "ADVANCE",
  "COMPLAINT",
  "SETTINGS",
  "AUTH",
  "PAYROLL",
];

interface BackendAuditRecord {
  id: string;
  actor_user_id?: string | null;
  actor_label?: string | null;
  category: string;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip_address?: string | null;
  details?: string | null;
  prev_hash?: string | null;
  entry_hash?: string | null;
  created_at: string;
}

export default function AuditLogPage() {
  const { lang } = useLanguage();
  const { showToast } = useToast();

  const [storeLogs, setStoreLogs] = useState<AuditLogEntry[]>([]);
  const [backendLogs, setBackendLogs] = useState<AuditLogEntry[]>([]);
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedQuery = useDebounce(searchQuery, 250);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [isSyncing, setIsSyncing] = useState(false);
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);

  const loadFromStore = useCallback(() => {
    const store = getCRMStore();
    setStoreLogs(Array.isArray(store.auditLogs) ? store.auditLogs : []);
  }, []);

  const fetchBackendLogs = useCallback(async () => {
    try {
      const { API_BASE_URL } = await import("@/lib/api");
      const res = await fetch(`${API_BASE_URL}/audit/?limit=100`, {
        credentials: "include",
      });
      if (res.ok) {
        const json = await res.json();
        const rows: BackendAuditRecord[] = Array.isArray(json?.logs) ? json.logs : [];
        const mapped: AuditLogEntry[] = rows.map((r) => ({
          id: String(r.id),
          actor: r.actor_label || String(r.actor_user_id || "System"),
          category: r.category,
          action: r.action,
          entity: `${r.entity_type}${r.entity_id ? ` ${r.entity_id}` : ""}`,
          entityType: r.entity_type,
          entityId: r.entity_id || undefined,
          before: r.before || null,
          after: r.after || null,
          ip: r.ip_address || "—",
          details: r.details || "",
          prevHash: r.prev_hash || undefined,
          entryHash: r.entry_hash || undefined,
          timestamp: new Date(r.created_at).toLocaleString("en-US", {
            month: "short",
            day: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
          }),
          createdAt: r.created_at,
        }));
        setBackendLogs(mapped);
      }
    } catch {
      // Backend cookie session optional in dual-homed sync mode
    }
  }, []);

  const handleRefresh = async () => {
    setIsSyncing(true);
    try {
      await Promise.all([pullStoreFromCloud(true), fetchBackendLogs()]);
      loadFromStore();
      showToast(
        lang === "hi" ? "✓ ऑडिट लॉग क्लाउड से सिंक हो गए" : "✓ Audit logs synced from cloud"
      );
    } catch {
      showToast(
        lang === "hi" ? "⚠️ ऑडिट लॉग लोड करने में समस्या आई" : "⚠️ Failed to sync audit logs",
        { type: "error" }
      );
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    let active = true;
    const unsub = subscribeToCRMStore(loadFromStore);

    Promise.resolve()
      .then(async () => {
        if (!active) return;
        loadFromStore();
        setIsSyncing(true);
        await Promise.all([pullStoreFromCloud(true), fetchBackendLogs()]);
        if (active) loadFromStore();
      })
      .finally(() => {
        if (active) setIsSyncing(false);
      });

    return () => {
      active = false;
      unsub();
    };
  }, [loadFromStore, fetchBackendLogs]);

  useEffect(() => {
    if (!selectedLog) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedLog(null);
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [selectedLog]);

  const combinedLogs = useMemo(() => {
    const map = new Map<string, AuditLogEntry>();
    storeLogs.forEach((l) => {
      if (l && l.id) map.set(l.id, l);
    });
    backendLogs.forEach((l) => {
      if (l && l.id && !map.has(l.id)) map.set(l.id, l);
    });
    return Array.from(map.values());
  }, [storeLogs, backendLogs]);

  const filteredLogs = useMemo(
    () => filterAuditLogs(combinedLogs, categoryFilter, debouncedQuery, dateFrom, dateTo),
    [combinedLogs, categoryFilter, debouncedQuery, dateFrom, dateTo]
  );

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedLogs = filteredLogs.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const handleExportCSV = () => {
    if (filteredLogs.length === 0) {
      showToast(
        lang === "hi" ? "⚠️ एक्सपोर्ट करने के लिए कोई लॉग उपलब्ध नहीं है" : "⚠️ No audit entries to export",
        { type: "error" }
      );
      return;
    }
    const headers = [
      "Timestamp",
      "Actor",
      "Category",
      "Action",
      "Entity",
      "Details",
      "IP Address",
      "Entry SHA-256",
    ];
    const rows = filteredLogs.map((l) => [
      l.timestamp || l.createdAt || "",
      l.actor || "",
      l.category || "",
      l.action || "",
      l.entity || "",
      l.details || "",
      l.ip || "",
      l.entryHash || "",
    ]);
    const csv =
      "data:text/csv;charset=utf-8," +
      [headers, ...rows]
        .map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))
        .join("\n");
    const link = document.createElement("a");
    link.setAttribute("href", encodeURI(csv));
    link.setAttribute("download", `audit_logs_${new Date().toISOString().split("T")[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast(lang === "hi" ? "✓ ऑडिट लॉग CSV डाउनलोड हो गई" : "✓ Audit logs exported to CSV");
  };

  const getCategoryBadgeClass = (cat: string) => {
    switch (cat.toUpperCase()) {
      case "AUTH":
        return "bg-purple-50 text-purple-700 border-purple-200";
      case "SETTINGS":
        return "bg-amber-50 text-amber-800 border-amber-200";
      case "EMPLOYEE":
      case "PAYROLL":
        return "bg-emerald-50 text-emerald-700 border-emerald-200";
      case "COMPLAINT":
      case "ADVANCE":
        return "bg-red-50 text-red-700 border-red-200";
      default:
        return "bg-blue-50 text-blue-700 border-blue-200";
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-primary border border-blue-200 flex items-center justify-center shrink-0">
              <History className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
                {lang === "hi" ? "सिस्टम ऑडिट लॉग" : "System Audit Log"}
              </h1>
              <p className="text-sm text-slate-500 mt-0.5">
                {lang === "hi"
                  ? "सभी महत्वपूर्ण ऑपरेशंस का छेड़छाड़-रोधी (SHA-256) सुरक्षा रिकॉर्ड।"
                  : "Append-only cryptographic security audit trail for all business-critical operations."}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>
              {lang === "hi"
                ? `SHA-256 चेन सक्रिय (${combinedLogs.length})`
                : `SHA-256 Chain Active (${combinedLogs.length})`}
            </span>
          </span>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isSyncing}
            aria-label={lang === "hi" ? "लॉग सिंक करें" : "Sync audit logs"}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={14} className={isSyncing ? "animate-spin" : ""} aria-hidden="true" />
            <span>{lang === "hi" ? "सिंक करें" : "Refresh"}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-4 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-xs font-bold shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
          >
            <Download size={14} aria-hidden="true" />
            <span>{lang === "hi" ? "CSV एक्सपोर्ट" : "Export CSV"}</span>
          </button>
        </div>
      </div>

      {isSyncing && (
        <LoadingSpinner
          label={lang === "hi" ? "क्लाउड से ऑडिट लॉग लोड हो रहे हैं..." : "Syncing audit logs from cloud..."}
        />
      )}

      {/* Search & Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3 space-y-1">
            <label htmlFor="audit-category-filter" className="text-xs font-semibold text-slate-700">
              {lang === "hi" ? "श्रेणी (Category)" : "Category"}
            </label>
            <select
              id="audit-category-filter"
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value);
                setPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 font-semibold focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {AUDIT_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat === "ALL" ? (lang === "hi" ? "सभी श्रेणियाँ" : "All Categories") : cat}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 space-y-1">
            <label htmlFor="audit-date-from" className="text-xs font-semibold text-slate-700">
              {lang === "hi" ? "दिनांक से" : "From Date"}
            </label>
            <input
              id="audit-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-xs text-slate-800 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>

          <div className="sm:col-span-2 space-y-1">
            <label htmlFor="audit-date-to" className="text-xs font-semibold text-slate-700">
              {lang === "hi" ? "दिनांक तक" : "To Date"}
            </label>
            <input
              id="audit-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-2 text-xs text-slate-800 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>

          <div className="sm:col-span-4 space-y-1">
            <label htmlFor="audit-search-input" className="text-xs font-semibold text-slate-700">
              {lang === "hi" ? "खोजें (Search)" : "Search Logs"}
            </label>
            <div className="relative">
              <input
                id="audit-search-input"
                type="text"
                placeholder={
                  lang === "hi"
                    ? "यूज़र, एक्शन, एंटिटी या विवरण..."
                    : "Search actor, action, entity, details, IP..."
                }
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-8 pr-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
            </div>
          </div>

          <div className="sm:col-span-1">
            <button
              type="button"
              onClick={() => {
                setCategoryFilter("ALL");
                setSearchQuery("");
                setDateFrom("");
                setDateTo("");
                setPage(1);
              }}
              className="w-full px-3 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              {lang === "hi" ? "साफ" : "Clear"}
            </button>
          </div>
        </div>
      </div>

      {/* Audit Log Table with Mobile Horizontal Scroll Wrapper */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto max-h-[68vh]">
          <table className="w-full text-left text-sm border-collapse">
            <thead className="bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider sticky top-0 z-10">
              <tr>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "समय" : "Timestamp"}</th>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "कर्ता (Actor)" : "Actor"}</th>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "श्रेणी" : "Category"}</th>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "कार्य (Action)" : "Action"}</th>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "एंटिटी / विवरण" : "Entity / Details"}</th>
                <th scope="col" className="py-3.5 px-5">{lang === "hi" ? "IP पता" : "IP Address"}</th>
                <th scope="col" className="py-3.5 px-5 text-right">{lang === "hi" ? "डेटा अंतर" : "Diff"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-xs text-slate-400">
                    <History className="w-8 h-8 mx-auto mb-2 text-slate-300" aria-hidden="true" />
                    {lang === "hi"
                      ? "फिल्टर से मेल खाने वाले कोई वास्तविक ऑडिट रिकॉर्ड नहीं मिले।"
                      : "No real audit entries found matching the selected criteria."}
                  </td>
                </tr>
              ) : (
                paginatedLogs.map((log) => (
                  <tr
                    key={log.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect audit entry ${log.action} for ${log.entity}`}
                    onClick={() => setSelectedLog(log)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedLog(log);
                      }
                    }}
                    className="hover:bg-blue-50/30 focus-visible:outline-none focus-visible:bg-blue-50/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary transition-colors cursor-pointer"
                  >
                    <td className="py-3.5 px-5 text-slate-500 font-mono text-xs whitespace-nowrap">
                      {log.timestamp || log.createdAt}
                    </td>
                    <td className="py-3.5 px-5 font-semibold text-slate-900 text-xs">{log.actor}</td>
                    <td className="py-3.5 px-5 whitespace-nowrap">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${getCategoryBadgeClass(
                          log.category
                        )}`}
                      >
                        {log.category}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 font-mono text-xs font-bold text-slate-700 whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-3.5 px-5 text-xs text-slate-600 max-w-md">
                      <strong className="text-slate-900">{log.entity}</strong> — {log.details}
                    </td>
                    <td className="py-3.5 px-5 text-slate-400 font-mono text-xs whitespace-nowrap">
                      {log.ip || "—"}
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => setSelectedLog(log)}
                        aria-label={`Inspect JSON diff for ${log.action}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-primary rounded-lg text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>{lang === "hi" ? "देखें" : "View Diff"}</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
            <span>
              {lang === "hi"
                ? `${filteredLogs.length} में से ${(safePage - 1) * PAGE_SIZE + 1}–${Math.min(
                    safePage * PAGE_SIZE,
                    filteredLogs.length
                  )} लॉग`
                : `Showing ${(safePage - 1) * PAGE_SIZE + 1}–${Math.min(
                    safePage * PAGE_SIZE,
                    filteredLogs.length
                  )} of ${filteredLogs.length} entries`}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage === 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="Previous page"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="font-mono font-bold px-2">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage === totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="Next page"
                className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* BEFORE / AFTER DIFF VIEWER MODAL */}
      {selectedLog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="audit-diff-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in"
        >
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between pb-3 border-b border-slate-100">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${getCategoryBadgeClass(
                      selectedLog.category
                    )}`}
                  >
                    {selectedLog.category}
                  </span>
                  <span className="font-mono text-xs font-bold text-slate-700">
                    {selectedLog.action}
                  </span>
                </div>
                <h3 id="audit-diff-title" className="text-lg font-bold text-slate-900 mt-1">
                  {selectedLog.entity}
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  {selectedLog.actor} • {selectedLog.timestamp || selectedLog.createdAt} • IP:{" "}
                  {selectedLog.ip || "—"}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close audit detail dialog"
                onClick={() => setSelectedLog(null)}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 text-xs text-slate-700 leading-relaxed">
              {selectedLog.details}
            </div>

            {/* Cryptographic Chain Metadata */}
            {(selectedLog.entryHash || selectedLog.prevHash) && (
              <div className="p-3.5 bg-emerald-50/70 border border-emerald-200 rounded-2xl space-y-1.5 text-[11px] font-mono">
                <div className="flex items-center gap-1.5 text-emerald-800 font-bold">
                  <Lock size={12} aria-hidden="true" />
                  <span>
                    {lang === "hi"
                      ? "क्रिप्टोग्राफिक SHA-256 हैश चेन सत्यापित"
                      : "Cryptographic SHA-256 Hash Chain"}
                  </span>
                </div>
                <div className="text-slate-600 truncate">
                  <strong>Prev:</strong> {selectedLog.prevHash || "GENESIS"}
                </div>
                <div className="text-emerald-900 truncate">
                  <strong>Hash:</strong> {selectedLog.entryHash}
                </div>
              </div>
            )}

            {/* Side-by-Side Before / After JSON */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="bg-red-50/70 px-3.5 py-2 border-b border-slate-200 font-bold text-red-800">
                  {lang === "hi" ? "पहले (Before)" : "Before State"}
                </div>
                <pre className="p-3 bg-slate-950 text-slate-100 font-mono text-[11px] overflow-x-auto max-h-60">
                  {selectedLog.before
                    ? JSON.stringify(selectedLog.before, null, 2)
                    : lang === "hi"
                    ? "कोई पिछला डेटा नहीं (नया निर्माण)"
                    : "null (Newly created entity)"}
                </pre>
              </div>

              <div className="border border-slate-200 rounded-2xl overflow-hidden">
                <div className="bg-emerald-50/70 px-3.5 py-2 border-b border-slate-200 font-bold text-emerald-800">
                  {lang === "hi" ? "बाद में (After)" : "After State"}
                </div>
                <pre className="p-3 bg-slate-950 text-emerald-200 font-mono text-[11px] overflow-x-auto max-h-60">
                  {selectedLog.after
                    ? JSON.stringify(selectedLog.after, null, 2)
                    : lang === "hi"
                    ? "कोई नया पेलोड नहीं"
                    : "null (No state payload)"}
                </pre>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="px-5 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                {lang === "hi" ? "बंद करें" : "Close"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
