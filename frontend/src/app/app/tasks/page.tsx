"use client";

import React, { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  CheckSquare,
  Clock,
  Upload,
  CheckCircle2,
  AlertCircle,
  Camera,
  Image as ImageIcon,
  Check,
  ShieldCheck,
  X,
  RotateCcw,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import {
  getCRMStore,
  submitTaskEvidenceInStore,
  updateTaskStatusInStore,
  subscribeToCRMStore,
  getEmployeeLiveStatus,
  isTaskAssignedToEmployee,
  TaskItem,
} from "@/lib/store";
import { pushStoreToCloud, getLastPushError } from "@/lib/syncEngine";

type TaskFilterTab = "ALL" | "PENDING" | "SUBMITTED" | "COMPLETED";

const MAX_TASK_PHOTOS = 5;
const MAX_TOTAL_BYTES = 2.5 * 1024 * 1024;

function getTaskPhotoList(task: TaskItem): string[] {
  if (Array.isArray(task.evidenceFiles) && task.evidenceFiles.length > 0) {
    return task.evidenceFiles.filter((f) => typeof f === "string" && f.trim().length > 0);
  }
  return task.evidenceFile ? [task.evidenceFile] : [];
}

function compressTaskImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read_error"));
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      const img = new Image();
      img.onerror = () => reject(new Error("image_error"));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let width = img.width;
        let height = img.height;
        const maxDim = 900;
        if (width > height && width > maxDim) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else if (height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL("image/jpeg", 0.62));
        } else {
          resolve(dataUrl);
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export default function EmployeeTasksPage() {
  const { user } = useAuth();
  const { lang } = useLanguage();
  const empCode = (user?.employee_id || "").trim().toUpperCase();
  const empName = (user?.full_name || user?.name || "").trim().toLowerCase();

  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [filterTab, setFilterTab] = useState<TaskFilterTab>("ALL");
  const [isPresentToday, setIsPresentToday] = useState(true);
  const [activeTask, setActiveTask] = useState<TaskItem | null>(null);
  const [evidenceNote, setEvidenceNote] = useState("");
  const [evidenceImages, setEvidenceImages] = useState<string[]>([]);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [isCompressing, setIsCompressing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const loadTasks = useCallback(() => {
    const store = getCRMStore();
    setIsPresentToday(
      empCode ? getEmployeeLiveStatus(store, empCode, user?.full_name || user?.name).isOnDuty : false
    );
    const allTasks = store.tasks || [];
    const myFilteredTasks = allTasks.filter((task) =>
      isTaskAssignedToEmployee(task, empCode, empName)
    );

    const parseEmpTaskTime = (t: TaskItem): number => {
      if (!t) return 0;
      if (t.id && typeof t.id === "string" && t.id.startsWith("tsk-")) {
        const num = parseInt(t.id.replace(/\D/g, ""), 10);
        if (num > 1000000000) return num;
      }
      const safeStr = String(t.created || "").replace(/\s+at\s+/i, ", ").trim();
      const d = new Date(safeStr).getTime();
      return Number.isNaN(d) ? 0 : d;
    };
    const sorted = [...myFilteredTasks].sort(
      (a, b) => parseEmpTaskTime(b) - parseEmpTaskTime(a)
    );

    setTasks(sorted);
  }, [empCode, empName, user?.full_name, user?.name]);

  useEffect(() => {
    void Promise.resolve().then(loadTasks);
    const unsubscribe = subscribeToCRMStore(loadTasks);
    return () => unsubscribe();
  }, [loadTasks]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const filteredTasks = useMemo(() => {
    if (filterTab === "ALL") return tasks;
    if (filterTab === "PENDING") return tasks.filter((t) => t.status === "Assigned" || t.status === "In Progress");
    if (filterTab === "SUBMITTED") return tasks.filter((t) => t.status === "Submitted");
    return tasks.filter((t) => t.status === "Completed");
  }, [tasks, filterTab]);

  const handleStartTask = async (taskId: string) => {
    updateTaskStatusInStore(taskId, "In Progress");
    const synced = await pushStoreToCloud(getCRMStore());
    showToast(
      synced
        ? lang === "hi"
          ? "✓ कार्य प्रगति में मार्क किया गया"
          : "✓ Task marked as In Progress"
        : lang === "hi"
        ? "डिवाइस पर अपडेट हुआ (ऑफ़लाइन — सिंक बाकी)।"
        : "Updated locally (offline — sync pending)."
    );
  };

  const handleMultiImageFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (fileList.length === 0) return;

    const remainingSlots = MAX_TASK_PHOTOS - evidenceImages.length;
    if (remainingSlots <= 0) {
      setEvidenceError(
        lang === "hi"
          ? "अधिकतम 5 फ़ोटो ही अपलोड किए जा सकते हैं।"
          : "Maximum 5 photos allowed per task submission."
      );
      return;
    }

    const candidates = fileList.slice(0, remainingSlots);
    for (const f of candidates) {
      if (!f.type.startsWith("image/")) {
        setEvidenceError(
          lang === "hi" ? "कृपया केवल फ़ोटो (इमेज फ़ाइल) चुनें।" : "Please select valid image files only."
        );
        return;
      }
      if (f.size > 8 * 1024 * 1024) {
        setEvidenceError(
          lang === "hi" ? "प्रत्येक फ़ोटो 8MB से कम होनी चाहिए।" : "Each selected photo must be under 8MB."
        );
        return;
      }
    }

    setEvidenceError(null);
    setIsCompressing(true);
    try {
      const compressed = await Promise.all(candidates.map((f) => compressTaskImage(f)));
      const merged = [...evidenceImages, ...compressed].slice(0, MAX_TASK_PHOTOS);
      const totalApproxBytes = merged.reduce((sum, s) => sum + s.length, 0);
      if (totalApproxBytes > MAX_TOTAL_BYTES) {
        setEvidenceError(
          lang === "hi"
            ? "कुल फ़ोटो साइज़ 2.5MB से अधिक हो गया है। कृपया कम फ़ोटो चुनें।"
            : "Combined photo payload exceeds 2.5MB limit. Remove a photo to stay fast."
        );
        return;
      }
      setEvidenceImages(merged);
      if (fileList.length > remainingSlots) {
        setEvidenceError(
          lang === "hi"
            ? `केवल पहले ${remainingSlots} फ़ोटो जोड़े गए (सीमा 5 फ़ोटो है)।`
            : `Added ${remainingSlots} photo(s) to fit the 5-photo limit.`
        );
      }
    } catch {
      setEvidenceError(
        lang === "hi" ? "कुछ फ़ोटो लोड नहीं हो सकीं। पुनः प्रयास करें।" : "Failed to process selected image(s)."
      );
    } finally {
      setIsCompressing(false);
    }
  };

  const handleSubmitEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTask) return;
    if (!evidenceNote.trim()) {
      setEvidenceError(
        lang === "hi"
          ? "सबूत भेजने से पहले कृपया संक्षिप्त कार्य टिप्पणी लिखें।"
          : "Please enter completion remarks before submitting proof."
      );
      return;
    }

    setEvidenceError(null);
    setIsSubmitting(true);
    try {
      submitTaskEvidenceInStore(
        activeTask.id,
        evidenceNote.trim(),
        evidenceImages.length > 0 ? evidenceImages : undefined
      );

      setActiveTask(null);
      setEvidenceNote("");
      setEvidenceImages([]);

      const synced = await pushStoreToCloud(getCRMStore());
      const pushErr = !synced ? getLastPushError() : null;
      showToast(
        synced
          ? lang === "hi"
            ? "✓ कार्य प्रमाण एडमिन समीक्षा के लिए भेजा गया!"
            : "✓ Task evidence submitted to Admin for review!"
          : pushErr?.status === 401
          ? lang === "hi"
            ? "सेशन समाप्त — कृपया दोबारा लॉगिन करें।"
            : "Session expired — please sign in again."
          : pushErr?.message && pushErr.status && pushErr.status >= 400 && pushErr.status < 500
          ? pushErr.message
          : lang === "hi"
          ? "प्रमाण डिवाइस पर सहेजा गया (ऑफ़लाइन — सिंक बाकी)।"
          : "Evidence saved locally (offline — sync pending)."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const statusLabel = (status: TaskItem["status"]) => {
    if (lang !== "hi") return status;
    if (status === "Completed") return "पूर्ण";
    if (status === "Submitted") return "समीक्षाधीन";
    if (status === "In Progress") return "प्रगति में";
    return "नया कार्य";
  };

  const pendingCount = tasks.filter((t) => t.status === "Assigned" || t.status === "In Progress").length;
  const submittedCount = tasks.filter((t) => t.status === "Submitted").length;
  const completedCount = tasks.filter((t) => t.status === "Completed").length;

  return (
    <div className="space-y-4 pb-28">
      {/* Toast */}
      {toastMessage && (
        <motion.div
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed top-16 left-4 right-4 z-50 max-w-md mx-auto p-3 bg-slate-900 text-white text-xs font-semibold rounded-xl shadow-lg flex items-center justify-between border border-slate-700"
        >
          <span>{toastMessage}</span>
          <Check size={14} className="text-emerald-400 shrink-0" />
        </motion.div>
      )}

      {/* Ref 2 Center Header: Title + GPS On-Duty Pill */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
            {lang === "hi" ? `मेरे कार्य (${tasks.length})` : `My Work Tasks (${tasks.length})`}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {lang === "hi"
              ? `${user?.full_name || "आपको"} सौंपे गए कार्य`
              : `Operational tasks assigned to ${user?.full_name || "you"}`}
          </p>
        </div>

        {isPresentToday ? (
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-600 text-white text-[11px] font-bold shadow-xs shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
            {lang === "hi" ? "GPS ड्यूटी पर" : "GPS On-Duty"}
          </span>
        ) : (
          <Link
            href="/app"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-amber-100 border border-amber-300 text-amber-800 text-[11px] font-bold shrink-0"
          >
            <AlertCircle size={12} />
            {lang === "hi" ? "चेक-इन करें" : "Check-In"}
          </Link>
        )}
      </div>

      {/* Filter Pills Row (Ref 2 Spec) */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: "ALL", label: lang === "hi" ? `सभी (${tasks.length})` : `All (${tasks.length})` },
            { id: "PENDING", label: lang === "hi" ? `लंबित (${pendingCount})` : `Pending (${pendingCount})` },
            { id: "SUBMITTED", label: lang === "hi" ? `समीक्षा (${submittedCount})` : `Submitted (${submittedCount})` },
            { id: "COMPLETED", label: lang === "hi" ? `पूर्ण (${completedCount})` : `Completed (${completedCount})` },
          ] as const
        ).map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setFilterTab(pill.id)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold shrink-0 transition-colors border cursor-pointer ${
              filterTab === pill.id
                ? "bg-slate-900 text-white border-slate-900 shadow-2xs"
                : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
            }`}
          >
            {pill.label}
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {filteredTasks.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-3xl p-10 text-center text-slate-400 space-y-2 shadow-2xs">
            <CheckSquare size={36} className="mx-auto text-slate-300" />
            <p className="font-semibold text-slate-700 text-sm">
              {lang === "hi" ? "कोई कार्य नहीं मिला" : "No tasks in this view"}
            </p>
            <p className="text-xs text-slate-400">
              {lang === "hi"
                ? "प्रबंधन द्वारा दिया गया नया कार्य तुरंत यहाँ दिखाई देगा।"
                : "New tasks assigned by admin will appear here immediately."}
            </p>
          </div>
        ) : (
          filteredTasks.map((task, i) => {
            const taskPhotos = getTaskPhotoList(task);
            const hasRevisionRequest =
              task.status === "In Progress" &&
              (Boolean(task.evidenceNote?.includes("[REJECTED")) || Boolean(task.evidenceNote));

            return (
              <motion.div
                key={task.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(i * 0.03, 0.2) }}
                className="bg-white border border-slate-200/90 rounded-3xl p-4 shadow-xs space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-bold text-slate-900 text-sm leading-snug">{task.title}</h3>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span
                        className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                          task.priority === "Urgent"
                            ? "bg-red-600 text-white border-red-600"
                            : task.priority === "High"
                            ? "bg-red-50 text-red-700 border-red-200"
                            : "bg-slate-100 text-slate-700 border-slate-200"
                        }`}
                      >
                        {task.priority} {lang === "hi" ? "प्राथमिकता" : "Priority"}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 font-medium">
                        <Clock size={12} className="text-slate-400" />
                        {lang === "hi" ? "देय:" : "Due:"} {task.due}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold border shrink-0 ${
                      task.status === "Completed"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : task.status === "Submitted"
                        ? "bg-purple-50 text-purple-700 border-purple-200"
                        : task.status === "In Progress"
                        ? "bg-amber-50 text-amber-700 border-amber-200"
                        : "bg-blue-50 text-blue-700 border-blue-200"
                    }`}
                  >
                    {statusLabel(task.status)}
                  </span>
                </div>

                {task.description && (
                  <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-2xl border border-slate-100 leading-relaxed">
                    {task.description}
                  </p>
                )}

                {hasRevisionRequest && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs text-rose-900 flex items-start gap-2">
                    <RotateCcw size={14} className="text-rose-600 mt-0.5 shrink-0" />
                    <div>
                      <div className="font-bold">
                        {lang === "hi" ? "पुनः सुधार आवश्यक (Revision Requested)" : "Revision Requested by Admin"}
                      </div>
                      <p className="text-[11px] text-rose-700 mt-0.5">{task.evidenceNote}</p>
                    </div>
                  </div>
                )}

                {task.status === "Submitted" ? (
                  <div className="p-3 bg-purple-50 border border-purple-200 rounded-2xl text-xs text-purple-900 space-y-2">
                    <div className="flex items-center gap-1.5 font-bold">
                      <ShieldCheck size={14} className="text-purple-600" />
                      <span>
                        {lang === "hi"
                          ? "सबूत जमा हुआ (एडमिन समीक्षा में)"
                          : "Evidence Submitted (Under Admin Review)"}
                      </span>
                    </div>
                    <p className="text-[11px] text-purple-700">
                      <strong>{lang === "hi" ? "टिप्पणी:" : "Note:"}</strong>{" "}
                      {task.evidenceNote || (lang === "hi" ? "टिप्पणी जमा की गई" : "Verification note submitted")}
                    </p>
                    {taskPhotos.filter((p) => p.startsWith("data:image") || p.startsWith("http")).length > 0 && (
                      <div className="flex gap-2 overflow-x-auto pt-1">
                        {taskPhotos
                          .filter((p) => p.startsWith("data:image") || p.startsWith("http"))
                          .map((src, idx) => (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img
                              key={idx}
                              src={src}
                              alt={`Uploaded proof ${idx + 1}`}
                              className="w-16 h-16 object-cover rounded-xl border border-purple-200 shadow-2xs shrink-0"
                            />
                          ))}
                      </div>
                    )}
                  </div>
                ) : task.status === "Completed" ? (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-2xl text-xs text-emerald-900 flex items-center justify-center gap-1.5 font-bold">
                    <CheckCircle2 size={15} className="text-emerald-600" />
                    <span>
                      {lang === "hi" ? "कार्य सत्यापित व पूर्ण" : "Task Verified & Completed"}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 pt-1">
                    {task.status === "Assigned" && (
                      <button
                        type="button"
                        onClick={() => handleStartTask(task.id)}
                        className="min-h-[44px] px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-2xl text-xs font-bold transition-colors cursor-pointer"
                      >
                        {lang === "hi" ? "शुरू करें" : "Start Task"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTask(task);
                        setEvidenceNote("");
                        setEvidenceImages([]);
                        setEvidenceError(null);
                      }}
                      className="flex-1 min-h-[44px] py-2.5 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-2xl text-xs font-bold transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Upload size={14} />
                      <span>{lang === "hi" ? "कार्य पूर्ण करें / सबूत भेजें" : "Submit Task Proof"}</span>
                    </button>
                  </div>
                )}
              </motion.div>
            );
          })
        )}
      </div>

      {/* TASK COMPLETION MULTI-PHOTO BOTTOM SHEET (Ref 2 Center Screen) */}
      {activeTask && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in"
          onClick={() => !isSubmitting && setActiveTask(null)}
        >
          <div
            className="bg-white rounded-t-3xl sm:rounded-3xl max-w-md w-full p-5 pb-8 sm:p-6 shadow-2xl border-t sm:border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-300 rounded-full mx-auto sm:hidden" />
            <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-100">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600">
                  {lang === "hi" ? "कार्य पूर्णता प्रमाण (1–5 फ़ोटो)" : "Task Completion Proof (Up to 5 Photos)"}
                </span>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">{activeTask.title}</h3>
              </div>
              <button
                type="button"
                aria-label="Close proof sheet"
                onClick={() => setActiveTask(null)}
                className="w-9 h-9 rounded-full text-slate-400 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmitEvidence} className="space-y-4">
              {evidenceError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-[11px] font-bold text-red-700 flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{evidenceError}</span>
                </div>
              )}

              {/* Attached Photos Strip (1/5 .. 5/5) */}
              {evidenceImages.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
                    <span>{lang === "hi" ? "चुनी गई फ़ोटो" : "Attached Photos"}</span>
                    <span className="font-mono text-emerald-700">
                      {evidenceImages.length}/{MAX_TASK_PHOTOS}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {evidenceImages.map((src, idx) => (
                      <div
                        key={idx}
                        className="relative aspect-square rounded-2xl overflow-hidden border border-slate-200 bg-slate-100 shadow-2xs"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={src} alt={`Proof ${idx + 1}`} className="w-full h-full object-cover" />
                        <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-emerald-600/90 text-white text-[9px] font-mono font-bold">
                          {idx + 1}/{evidenceImages.length}
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove photo ${idx + 1}`}
                          onClick={() =>
                            setEvidenceImages((prev) => prev.filter((_, pIdx) => pIdx !== idx))
                          }
                          className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-red-600 cursor-pointer"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Separate Camera & Multi-Select Gallery Buttons (Mobile capture gotcha fix) */}
              {evidenceImages.length < MAX_TASK_PHOTOS && (
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="min-h-[44px] cursor-pointer flex items-center justify-center gap-2 py-2.5 px-3 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 rounded-2xl text-xs font-bold transition-colors">
                    <Camera size={16} />
                    <span>
                      {isCompressing
                        ? "..."
                        : lang === "hi"
                        ? "कैमरा फोटो"
                        : "Camera Photo"}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      capture="environment"
                      className="hidden"
                      onChange={handleMultiImageFiles}
                    />
                  </label>

                  <label className="min-h-[44px] cursor-pointer flex items-center justify-center gap-2 py-2.5 px-3 bg-slate-50 hover:bg-slate-100 border border-slate-300 text-slate-800 rounded-2xl text-xs font-bold transition-colors">
                    <ImageIcon size={16} className="text-slate-600" />
                    <span>
                      {isCompressing
                        ? lang === "hi"
                          ? "तैयार..."
                          : "Compressing..."
                        : lang === "hi"
                        ? "गैलरी (एक से अधिक)"
                        : "Gallery (Multiple)"}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={handleMultiImageFiles}
                    />
                  </label>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {lang === "hi" ? "कार्य विवरण / टिप्पणी *" : "Remarks / Completion Note *"}
                </label>
                <textarea
                  rows={3}
                  required
                  value={evidenceNote}
                  onChange={(e) => {
                    setEvidenceNote(e.target.value);
                    setEvidenceError(null);
                  }}
                  placeholder={
                    lang === "hi"
                      ? "जैसे: बे 2 साफ किया और 40 यूनिट गिने..."
                      : "Remarks (e.g. Restocked shelves and verified stock count)..."
                  }
                  className="w-full p-3 text-xs bg-slate-50 border border-slate-200 rounded-2xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 text-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={isSubmitting || isCompressing}
                className="w-full min-h-[48px] py-3 bg-[#1a73e8] hover:bg-blue-700 disabled:opacity-60 text-white rounded-2xl text-sm font-bold shadow-sm flex items-center justify-center gap-2 cursor-pointer"
              >
                <Upload size={16} />
                <span>
                  {isSubmitting
                    ? lang === "hi"
                      ? "भेजा जा रहा है..."
                      : "Submitting..."
                    : lang === "hi"
                    ? "कार्य सबूत सबमिट करें"
                    : "Submit Task Proof"}
                </span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
