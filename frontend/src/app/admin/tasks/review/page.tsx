"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  Image as ImageIcon,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  X,
} from "lucide-react";
import { getCRMStore, reviewTaskInStore, subscribeToCRMStore, TaskItem } from "@/lib/store";
import { pushStoreToCloud } from "@/lib/syncEngine";

const getTaskPhotos = (t: TaskItem): string[] => {
  if (Array.isArray(t.evidenceFiles) && t.evidenceFiles.length > 0) {
    return t.evidenceFiles.filter((f) => typeof f === "string" && f.trim().length > 0);
  }
  return t.evidenceFile ? [t.evidenceFile] : [];
};

export default function ReviewQueuePage() {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    const loadTasks = () => {
      const store = getCRMStore();
      setTasks(store.tasks || []);
    };
    loadTasks();
    const unsubscribe = subscribeToCRMStore(loadTasks);
    return () => unsubscribe();
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const submissions = tasks.filter((t) => t.status === "Submitted");

  const handleReview = async (id: string, action: "Approved" | "Rejected") => {
    reviewTaskInStore(id, action);
    await pushStoreToCloud(getCRMStore());
    if (action === "Approved") {
      showToast("✓ Task verified, approved, and marked as Completed!");
    } else {
      showToast("Revision requested. Task moved back to In Progress for assignee.");
    }
  };

  const [lightboxPhotos, setLightboxPhotos] = useState<string[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState(0);

  return (
    <div className="space-y-6">
      {/* Toast */}
      {toastMessage && (
        <div className="fixed top-5 right-5 z-50 p-3.5 bg-slate-900 text-white text-xs font-semibold rounded-xl shadow-lg flex items-center gap-2 border border-slate-700 animate-in fade-in slide-in-from-top-2">
          <Check size={14} className="text-emerald-400" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Multi-Image Lightbox Carousel Modal */}
      {lightboxPhotos.length > 0 && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightboxPhotos([])}
        >
          <div
            className="relative max-w-3xl w-full bg-slate-900 rounded-2xl overflow-hidden shadow-2xl border border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-3 bg-slate-900/90 flex items-center justify-between border-b border-slate-800">
              <span className="text-xs font-semibold text-slate-300">
                Task Completion Photo Proof ({lightboxIndex + 1} / {lightboxPhotos.length})
              </span>
              <button
                type="button"
                onClick={() => setLightboxPhotos([])}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
              >
                <X size={14} /> Close
              </button>
            </div>
            <div className="relative p-3 flex items-center justify-center max-h-[75vh] overflow-auto bg-black/50">
              {lightboxPhotos.length > 1 && (
                <button
                  type="button"
                  aria-label="Previous photo"
                  onClick={() =>
                    setLightboxIndex((i) => (i - 1 + lightboxPhotos.length) % lightboxPhotos.length)
                  }
                  className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white flex items-center justify-center border border-slate-700 shadow-lg cursor-pointer"
                >
                  <ChevronLeft size={20} />
                </button>
              )}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightboxPhotos[lightboxIndex]}
                alt={`Evidence photo ${lightboxIndex + 1}`}
                className="max-h-[68vh] w-auto max-w-full rounded-lg object-contain shadow-md"
              />
              {lightboxPhotos.length > 1 && (
                <button
                  type="button"
                  aria-label="Next photo"
                  onClick={() => setLightboxIndex((i) => (i + 1) % lightboxPhotos.length)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-slate-900/80 hover:bg-slate-800 text-white flex items-center justify-center border border-slate-700 shadow-lg cursor-pointer"
                >
                  <ChevronRight size={20} />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Link
              href="/admin/tasks"
              className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1"
            >
              <ArrowLeft size={13} />
              <span>Back to Tasks</span>
            </Link>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Review Queue</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Inspect proof and verify task evidence submitted by assignees. Segregation of duties enforced.
          </p>
        </div>
        <div className="px-3.5 py-1.5 bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold rounded-xl self-start sm:self-auto flex items-center gap-2">
          <Clock size={14} />
          <span>{submissions.length} Submissions Pending Review</span>
        </div>
      </div>

      <div className="space-y-4">
        {submissions.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center text-slate-400">
            <CheckCircle2 size={36} className="mx-auto text-emerald-500 mb-2" />
            <p className="font-semibold text-slate-700">Review queue is empty!</p>
            <p className="text-xs text-slate-400">All task submissions have been reviewed and verified.</p>
          </div>
        ) : (
          submissions.map((sub) => (
            <div
              key={sub.id}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-3"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-sm text-slate-900">{sub.title}</h3>
                    <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-amber-100 text-amber-800 border border-amber-200">
                      {sub.priority} Priority
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Submitted by: <strong>{sub.assignee}</strong> ({sub.assigneeCode || "E001"}) • Due: {sub.due}
                  </p>
                </div>
                <span className="text-xs px-2.5 py-0.5 rounded-full font-bold bg-blue-100 text-blue-700 self-start md:self-auto border border-blue-200">
                  Awaiting Review
                </span>
              </div>

              {sub.description && (
                <p className="text-xs text-slate-600 bg-slate-50/70 p-2.5 rounded-xl border border-slate-100">
                  <strong>Task Brief:</strong> {sub.description}
                </p>
              )}

              <div className="bg-slate-50 p-3.5 rounded-xl text-xs space-y-3 text-slate-700 border border-slate-200">
                <p><strong>Assignee Evidence Note:</strong> {sub.evidenceNote || "Task completed and verified on-site."}</p>
                {(() => {
                  const photos = getTaskPhotos(sub);
                  if (photos.length === 0) return null;
                  const imageUrls = photos.filter((p) => p.startsWith("data:image") || p.startsWith("http"));
                  return (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center gap-1.5 text-slate-600 text-[11px] font-bold">
                        <ImageIcon size={13} className="text-blue-600" />
                        <span>
                          {photos.length} Photo{photos.length > 1 ? "s" : ""} Submitted (Click to inspect):
                        </span>
                      </div>
                      {imageUrls.length > 0 ? (
                        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                          {imageUrls.map((src, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setLightboxPhotos(imageUrls);
                                setLightboxIndex(idx);
                              }}
                              className="group relative overflow-hidden rounded-xl border-2 border-blue-300 hover:border-blue-600 shadow-xs transition-all cursor-pointer aspect-video bg-slate-100"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={src}
                                alt={`Submitted evidence ${idx + 1}`}
                                className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-200"
                              />
                              <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/65 text-white text-[10px] font-mono font-bold">
                                {idx + 1}/{imageUrls.length}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 text-blue-600 bg-white border border-slate-200 p-2 rounded-lg font-medium">
                          <ImageIcon size={14} />
                          <span>Evidence attachment: {photos.join(", ")}</span>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  onClick={() => handleReview(sub.id, "Rejected")}
                  className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded-xl text-xs font-semibold transition-colors border border-red-200 cursor-pointer"
                >
                  Request Revision
                </button>
                <button
                  onClick={() => handleReview(sub.id, "Approved")}
                  className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Check size={14} />
                  <span>Approve & Complete</span>
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
