"use client";

import React, { useState, useEffect, useMemo } from "react";
import {
  MessageSquare,
  CheckCircle2,
  Send,
  X,
  Search,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  getCRMStore,
  addComplaintCommentInStore,
  subscribeToCRMStore,
  ComplaintItem,
} from "@/lib/store";
import { useToast } from "@/lib/providers/toast-provider";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ComplaintStatusBadge } from "@/components/ui/complaint-status-badge";
import { filterComplaintsList, useDebounce } from "@/lib/ui-utils";

const PAGE_SIZE = 15;

export default function AdminComplaintsPage() {
  const { showToast } = useToast();
  const [complaints, setComplaints] = useState<ComplaintItem[]>([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const debouncedQuery = useDebounce(searchQuery, 250);
  const [page, setPage] = useState(1);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSavingReply, setIsSavingReply] = useState(false);

  const [selectedComplaint, setSelectedComplaint] = useState<ComplaintItem | null>(null);
  const [replyText, setReplyText] = useState("");
  const [newStatus, setNewStatus] = useState<ComplaintItem["status"]>("UNDER_INVESTIGATION");
  const [pendingConfirm, setPendingConfirm] = useState(false);

  const loadData = () => {
    const store = getCRMStore();
    setComplaints(store.complaints || []);
  };

  useEffect(() => {
    let active = true;
    const unsub = subscribeToCRMStore(loadData);

    Promise.resolve().then(() => {
      if (active) {
        loadData();
        setIsSyncing(true);
      }
    });

    import("@/lib/syncEngine")
      .then(async (mod) => {
        const data = await mod.pullStoreFromCloud(true);
        if (active) {
          if (data && Array.isArray(data.complaints)) setComplaints(data.complaints);
          setIsSyncing(false);
        }
      })
      .catch(() => {
        if (active) setIsSyncing(false);
      });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const commitReply = async () => {
    if (!selectedComplaint) return;
    const trimmedReply = replyText.trim();
    if (!trimmedReply) return;

    const prevComplaints = complaints;
    const prevSelected = selectedComplaint;
    const optimisticComment = {
      author: "System Administrator",
      role: "ADMIN" as const,
      text: trimmedReply,
      time: new Date().toLocaleDateString("en-US", {
        month: "short",
        day: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    };

    const updatedSelected: ComplaintItem = {
      ...selectedComplaint,
      status: newStatus,
      comments: [...(selectedComplaint.comments || []), optimisticComment],
    };
    setSelectedComplaint(updatedSelected);
    setComplaints((prev) =>
      prev.map((c) => (c.id === selectedComplaint.id ? updatedSelected : c))
    );
    setReplyText("");
    setPendingConfirm(false);
    setIsSavingReply(true);

    try {
      const ok = addComplaintCommentInStore(
        selectedComplaint.id,
        "System Administrator",
        "ADMIN",
        trimmedReply,
        newStatus
      );
      if (!ok) throw new Error("Complaint not found in store");

      const { pushStoreToCloud } = await import("@/lib/syncEngine");
      await pushStoreToCloud(getCRMStore());
      showToast(`✓ Response posted and status updated to "${newStatus}"!`);
    } catch {
      setComplaints(prevComplaints);
      setSelectedComplaint(prevSelected);
      setReplyText(trimmedReply);
      showToast("⚠️ Failed to sync response. Changes rolled back.", { type: "error" });
    } finally {
      setIsSavingReply(false);
    }
  };

  const handleSendReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedComplaint) return;
    if (!replyText.trim()) {
      showToast("⚠️ Please write a response remark before posting.", { type: "error" });
      return;
    }

    if ((newStatus === "RESOLVED" || newStatus === "REJECTED") && selectedComplaint.status !== newStatus) {
      setPendingConfirm(true);
      return;
    }

    commitReply();
  };

  const filteredComplaints = useMemo(
    () => filterComplaintsList(complaints, statusFilter, debouncedQuery),
    [complaints, statusFilter, debouncedQuery]
  );

  const totalPages = Math.max(1, Math.ceil(filteredComplaints.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginatedComplaints = filteredComplaints.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const getPriorityBadge = (p: ComplaintItem["priority"]) => {
    switch (p) {
      case "URGENT":
        return "bg-red-100 text-red-800 font-extrabold";
      case "HIGH":
        return "bg-amber-100 text-amber-800 font-bold";
      default:
        return "bg-slate-100 text-slate-700 font-medium";
    }
  };

  const openInspectModal = (comp: ComplaintItem) => {
    setSelectedComplaint(comp);
    setNewStatus(comp.status === "OPEN" ? "UNDER_INVESTIGATION" : comp.status);
  };

  return (
    <div className="space-y-6">
      <ConfirmDialog
        open={pendingConfirm}
        title={`Confirm Status Change to ${newStatus === "RESOLVED" ? "Resolved" : "Rejected"}`}
        description={`Are you sure you want to mark "${selectedComplaint?.subject}" as ${newStatus.toLowerCase()}? This notifies the employee and records the decision in the audit trail.`}
        confirmLabel={newStatus === "RESOLVED" ? "Mark as Resolved" : "Confirm Reject"}
        variant={newStatus === "REJECTED" ? "danger" : "primary"}
        isLoading={isSavingReply}
        onConfirm={commitReply}
        onCancel={() => setPendingConfirm(false)}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Workplace Helpdesk & Grievances</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Review staff incident reports, equipment issues, safety concerns, and track resolution timelines.
          </p>
        </div>
      </div>

      {isSyncing && <LoadingSpinner label="Syncing workplace grievances from cloud..." />}

      {/* Filter Tabs & Search Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none" role="tablist" aria-label="Complaint status filters">
            {[
              { label: "All Tickets", value: "ALL", count: complaints.length },
              { label: "Open Issues", value: "OPEN", count: complaints.filter((c) => c.status === "OPEN").length },
              {
                label: "Under Investigation",
                value: "UNDER_INVESTIGATION",
                count: complaints.filter((c) => c.status === "UNDER_INVESTIGATION").length,
              },
              { label: "Resolved", value: "RESOLVED", count: complaints.filter((c) => c.status === "RESOLVED").length },
            ].map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.value}
                onClick={() => {
                  setStatusFilter(tab.value);
                  setPage(1);
                }}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer ${
                  statusFilter === tab.value
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "bg-slate-50 text-slate-600 border border-slate-200 hover:border-slate-300"
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-72">
            <label htmlFor="complaint-search" className="sr-only">
              Search complaints
            </label>
            <input
              id="complaint-search"
              type="text"
              placeholder="Search subject, staff, category..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-8 py-2 text-xs text-slate-800 placeholder-slate-400 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary font-medium"
            />
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" aria-hidden="true" />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => {
                  setSearchQuery("");
                  setPage(1);
                }}
                className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Filter Chip Bar */}
        {(statusFilter !== "ALL" || searchQuery.trim() !== "") && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
            <span className="text-slate-400 font-semibold text-[11px]">Active Filters:</span>
            {statusFilter !== "ALL" && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("ALL");
                  setPage(1);
                }}
                aria-label={`Remove status filter ${statusFilter}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-blue-50 text-primary border border-blue-200 font-semibold hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <span>Status: {statusFilter.replace("_", " ")}</span>
                <X size={12} aria-hidden="true" />
              </button>
            )}
            {searchQuery.trim() !== "" && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setPage(1);
                }}
                aria-label={`Remove search term ${searchQuery.trim()}`}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 font-semibold hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <span>Query: &ldquo;{searchQuery.trim()}&rdquo;</span>
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Professional Bordered Table */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto max-h-[68vh]">
          <table className="w-full text-left text-sm border-collapse">
            <thead className="bg-slate-50/95 backdrop-blur-xs border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider sticky top-0 z-10">
              <tr>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Ticket Category</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Subject & Description</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Raised By</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Priority</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Status</th>
                <th scope="col" className="py-3.5 px-5 border-r border-slate-100">Reported Date</th>
                <th scope="col" className="py-3.5 px-5 text-right">Thread</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {paginatedComplaints.map((comp) => (
                <tr
                  key={comp.id}
                  tabIndex={0}
                  role="button"
                  aria-label={`Inspect complaint ${comp.subject} by ${comp.raisedBy}`}
                  className="hover:bg-blue-50/30 focus-visible:outline-none focus-visible:bg-blue-50/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary transition-colors group cursor-pointer"
                  onClick={() => openInspectModal(comp)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openInspectModal(comp);
                    }
                  }}
                >
                  <td className="py-3.5 px-5 border-r border-slate-100">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200/60">
                      {comp.category}
                    </span>
                  </td>

                  <td className="py-3.5 px-5 border-r border-slate-100 max-w-sm">
                    <div className="font-bold text-slate-900 text-sm group-hover:text-primary transition-colors">
                      {comp.subject}
                    </div>
                    <p className="text-xs text-slate-500 line-clamp-1 mt-0.5 leading-relaxed">
                      {comp.description}
                    </p>
                  </td>

                  <td className="py-3.5 px-5 border-r border-slate-100">
                    <div className="font-semibold text-slate-900">{comp.raisedBy}</div>
                    <div className="text-xs text-slate-500 font-mono">
                      {comp.employeeCode} • {comp.department}
                    </div>
                  </td>

                  <td className="py-3.5 px-5 border-r border-slate-100">
                    <span className={`text-[10px] px-2 py-0.5 rounded ${getPriorityBadge(comp.priority)}`}>
                      {comp.priority}
                    </span>
                  </td>

                  <td className="py-3.5 px-5 border-r border-slate-100 whitespace-nowrap">
                    <ComplaintStatusBadge status={comp.status} />
                  </td>

                  <td className="py-3.5 px-5 border-r border-slate-100 text-xs text-slate-500 font-mono whitespace-nowrap">
                    {comp.createdAt}
                  </td>

                  <td className="py-3.5 px-5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      aria-label={`Open investigation thread (${comp.comments?.length || 0} comments)`}
                      onClick={() => openInspectModal(comp)}
                      className="relative inline-flex items-center justify-center w-9 h-9 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl shadow-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 cursor-pointer"
                    >
                      <MessageSquare size={15} aria-hidden="true" />
                      {(comp.comments?.length || 0) > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center border-2 border-white"
                        >
                          {comp.comments.length}
                        </span>
                      )}
                    </button>
                  </td>
                </tr>
              ))}
              {paginatedComplaints.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    <CheckCircle2 className="w-8 h-8 mx-auto mb-2 text-slate-300" aria-hidden="true" />
                    No workplace grievances found under this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
            <span>
              Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredComplaints.length)} of{" "}
              {filteredComplaints.length} tickets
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

      {/* TICKET INVESTIGATION & REPLY DRAWER */}
      {selectedComplaint && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="complaint-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in"
        >
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 shadow-2xl border border-slate-100 max-h-[90vh] overflow-y-auto space-y-5">
            <div className="flex items-start justify-between pb-3 border-b border-slate-100">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-lg border border-blue-200/60">
                    {selectedComplaint.category}
                  </span>
                  <ComplaintStatusBadge status={selectedComplaint.status} />
                </div>
                <h3 id="complaint-modal-title" className="text-lg font-bold text-slate-900 mt-1">
                  {selectedComplaint.subject}
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  Reported by {selectedComplaint.raisedBy} ({selectedComplaint.employeeCode} -{" "}
                  {selectedComplaint.department}) • {selectedComplaint.createdAt}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close grievance investigation dialog"
                onClick={() => setSelectedComplaint(null)}
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 text-xs space-y-1">
              <span className="font-bold text-slate-700 uppercase tracking-wider text-[10px]">
                Original Employee Statement:
              </span>
              <p className="text-slate-800 leading-relaxed font-medium">
                &ldquo;{selectedComplaint.description}&rdquo;
              </p>
            </div>

            <div className="space-y-3">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Investigation Remarks & Audit Thread ({selectedComplaint.comments?.length || 0})
              </span>

              <div className="space-y-2.5 max-h-48 overflow-y-auto pr-1">
                {(selectedComplaint.comments || []).map((comm, idx) => (
                  <div
                    key={idx}
                    className={`p-3 rounded-2xl text-xs space-y-1 ${
                      comm.role === "ADMIN"
                        ? "bg-blue-50/80 border border-blue-200/70 ml-4"
                        : "bg-white border border-slate-200 mr-4"
                    }`}
                  >
                    <div className="flex justify-between items-center text-[10px]">
                      <span className="font-bold text-slate-800">
                        {comm.author} {comm.role === "ADMIN" && "★ Management"}
                      </span>
                      <span className="text-slate-400 font-mono">{comm.time}</span>
                    </div>
                    <p className="text-slate-700 leading-relaxed">{comm.text}</p>
                  </div>
                ))}
              </div>
            </div>

            <form onSubmit={handleSendReply} className="space-y-3 pt-3 border-t border-slate-100">
              <div className="space-y-1">
                <label htmlFor="complaint-reply-input" className="text-xs font-bold text-slate-700">
                  Add Management Remark / Action Taken *
                </label>
                <textarea
                  id="complaint-reply-input"
                  rows={3}
                  required
                  placeholder="Explain corrective action taken, inspection results, or resolution note..."
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary leading-relaxed"
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div className="flex items-center gap-2">
                  <label htmlFor="complaint-status-select" className="text-xs font-semibold text-slate-600">
                    Update Status:
                  </label>
                  <select
                    id="complaint-status-select"
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value as ComplaintItem["status"])}
                    className="bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <option value="UNDER_INVESTIGATION">Under Investigation</option>
                    <option value="RESOLVED">Mark as Resolved</option>
                    <option value="REJECTED">Reject / Dismiss</option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedComplaint(null)}
                    className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer hover:bg-slate-50"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingReply}
                    className="flex items-center gap-1.5 px-5 py-2 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-xs font-bold shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 cursor-pointer"
                  >
                    <Send size={14} aria-hidden="true" /> {isSavingReply ? "Saving..." : "Post & Save"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
