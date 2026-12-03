"use client";

import React, { useState, useEffect, useCallback } from "react";
import {
  AlertTriangle,
  Plus,
  Lock,
  Globe,
  MessageSquare,
  CheckCircle2,
  Clock,
  X,
  Send,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import {
  getCRMStore,
  subscribeToCRMStore,
  createComplaintInStore,
  addComplaintCommentInStore,
  ComplaintItem,
} from "@/lib/store";
import { pushStoreToCloud } from "@/lib/syncEngine";

export default function EmployeeComplaintsPage() {
  const { user } = useAuth();
  const { lang } = useLanguage();
  const myCode = (user?.employee_id || "").trim().toUpperCase();
  const myName = user?.full_name || user?.name || "Staff";

  const [complaints, setComplaints] = useState<ComplaintItem[]>([]);
  const [department, setDepartment] = useState("Operations");
  const [showNewModal, setShowNewModal] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyError, setReplyError] = useState<Record<string, string>>({});

  // New Complaint Form
  const [form, setForm] = useState<{
    category: ComplaintItem["category"];
    priority: ComplaintItem["priority"];
    visibility: ComplaintItem["visibility"];
    subject: string;
    description: string;
  }>({
    category: "Workplace Safety",
    priority: "MEDIUM",
    visibility: "EMPLOYEE_PRIVATE",
    subject: "",
    description: "",
  });

  const loadData = useCallback(() => {
    const store = getCRMStore();
    const profile = (store.employees || []).find(
      (e) => (e.code || "").trim().toUpperCase() === myCode
    );
    if (profile?.department) {
      setDepartment(profile.department);
    }

    const visibleComplaints = (store.complaints || [])
      .filter((c) => {
        if (c.visibility === "PUBLIC") return true;
        if (c.visibility === "ADMIN_ONLY") return false;
        return Boolean(myCode) && (c.employeeCode || "").trim().toUpperCase() === myCode;
      })
      .map((c) => ({
        ...c,
        comments: (c.comments || []).filter((comment) => !comment.isInternal),
      }));

    setComplaints(visibleComplaints);
  }, [myCode]);

  useEffect(() => {
    void Promise.resolve().then(loadData);
    const unsub = subscribeToCRMStore(loadData);
    return () => unsub();
  }, [loadData]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.subject.trim() || !form.description.trim()) {
      setFormError(
        lang === "hi"
          ? "कृपया विषय और विस्तृत विवरण दोनों भरें।"
          : "Please enter both a subject and detailed description."
      );
      return;
    }
    setFormError(null);

    createComplaintInStore({
      category: form.category,
      priority: form.priority,
      visibility: form.visibility,
      subject: form.subject.trim(),
      description: form.description.trim(),
      raisedBy: myName,
      employeeCode: myCode,
      department,
    });

    setShowNewModal(false);
    setForm({
      category: "Workplace Safety",
      priority: "MEDIUM",
      visibility: "EMPLOYEE_PRIVATE",
      subject: "",
      description: "",
    });

    const synced = await pushStoreToCloud(getCRMStore());
    showToast(
      synced
        ? lang === "hi"
          ? "✓ शिकायत सफलतापूर्वक सबमिट हो गई!"
          : "✓ Issue report submitted to management!"
        : lang === "hi"
        ? "डिवाइस पर सहेजा गया (ऑफ़लाइन — सिंक बाकी)।"
        : "Saved locally (offline — sync pending)."
    );
  };

  const handleReplySubmit = async (complaintId: string) => {
    const text = (replyDrafts[complaintId] || "").trim();
    if (!text) {
      setReplyError((prev) => ({
        ...prev,
        [complaintId]: lang === "hi" ? "कृपया संदेश लिखें।" : "Please enter a reply message.",
      }));
      return;
    }

    setReplyError((prev) => {
      const next = { ...prev };
      delete next[complaintId];
      return next;
    });

    const added = addComplaintCommentInStore(complaintId, myName, "EMPLOYEE", text);
    if (!added) return;

    setReplyDrafts((prev) => ({ ...prev, [complaintId]: "" }));
    const synced = await pushStoreToCloud(getCRMStore());
    showToast(
      synced
        ? lang === "hi"
          ? "✓ जवाब भेज दिया गया।"
          : "✓ Reply posted to ticket."
        : lang === "hi"
        ? "जवाब सहेजा गया (ऑफ़लाइन — सिंक बाकी)।"
        : "Reply saved locally (offline — sync pending)."
    );
  };

  const getStatusBadge = (status: ComplaintItem["status"]) => {
    switch (status) {
      case "OPEN":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-700 border border-red-200">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
            {lang === "hi" ? "खुला" : "Open"}
          </span>
        );
      case "UNDER_INVESTIGATION":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
            <Clock className="w-3 h-3 text-amber-600" />
            {lang === "hi" ? "जांच में" : "In Progress"}
          </span>
        );
      case "RESOLVED":
        return (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
            {lang === "hi" ? "समाधान हुआ" : "Resolved"}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">
            {status}
          </span>
        );
    }
  };

  const getPriorityBadge = (priority: ComplaintItem["priority"]) => {
    if (priority === "URGENT") return "text-red-700 bg-red-50 border-red-200";
    if (priority === "HIGH") return "text-amber-700 bg-amber-50 border-amber-200";
    if (priority === "LOW") return "text-slate-600 bg-slate-50 border-slate-200";
    return "text-blue-700 bg-blue-50 border-blue-200";
  };

  return (
    <div className="space-y-5 font-sans pb-12">
      {/* Toast */}
      {toastMessage && (
        <div className="fixed top-16 inset-x-4 z-50 max-w-md mx-auto bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-xl border border-slate-700 flex items-center gap-3 animate-in fade-in slide-in-from-top-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-xs font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div>
          <h1 className="text-xl font-bold text-slate-900 leading-tight">
            {lang === "hi" ? "हेल्पडेस्क और शिकायतें" : "Helpdesk & Grievances"}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {lang === "hi"
              ? "सुरक्षा, उपकरण या कार्यस्थल से जुड़ी समस्या बताएं"
              : "Report maintenance, facility or workplace concerns"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setShowNewModal(true);
          }}
          className="flex items-center gap-1.5 px-3.5 py-2.5 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition-colors cursor-pointer shrink-0"
        >
          <Plus size={16} />
          <span>{lang === "hi" ? "समस्या दर्ज करें" : "Report Issue"}</span>
        </button>
      </div>

      {/* Issues List */}
      <div className="space-y-3">
        {complaints.map((comp) => (
          <div
            key={comp.id}
            className="bg-white border border-slate-200/90 rounded-3xl p-4 sm:p-5 shadow-xs space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200/60 uppercase">
                    {comp.category}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded border ${
                      comp.visibility === "PUBLIC"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-slate-100 text-slate-700 border-slate-200"
                    }`}
                  >
                    {comp.visibility === "PUBLIC" ? <Globe size={10} /> : <Lock size={10} />}
                    {comp.visibility === "PUBLIC"
                      ? lang === "hi"
                        ? "सार्वजनिक"
                        : "Public"
                      : lang === "hi"
                      ? "निजी"
                      : "Private"}
                  </span>
                </div>
                <h3 className="font-bold text-sm text-slate-900 mt-1.5 break-words">{comp.subject}</h3>
              </div>
              {getStatusBadge(comp.status)}
            </div>

            <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-2xl leading-relaxed break-words">
              &ldquo;{comp.description}&rdquo;
            </p>

            {/* Conversation Timeline */}
            <div className="space-y-2 pt-2 border-t border-slate-100">
              {comp.comments.length > 0 && (
                <>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
                    <MessageSquare size={11} />
                    {lang === "hi" ? "बातचीत" : "Responses"} ({comp.comments.length})
                  </span>
                  {comp.comments.map((c, i) => (
                    <div
                      key={i}
                      className={`p-2.5 rounded-xl text-xs space-y-0.5 ${
                        c.role === "ADMIN"
                          ? "bg-blue-50 text-blue-950 border border-blue-100"
                          : "bg-slate-50 text-slate-800 border border-slate-100"
                      }`}
                    >
                      <div className="flex justify-between text-[10px] font-bold text-slate-500">
                        <span>
                          {c.author} {c.role === "ADMIN" && (lang === "hi" ? "★ प्रबंधन" : "★ Management")}
                        </span>
                        <span className="font-mono">{c.time}</span>
                      </div>
                      <p className="leading-relaxed">{c.text}</p>
                    </div>
                  ))}
                </>
              )}

              {/* Employee Reply Box */}
              {comp.status !== "RESOLVED" && comp.status !== "REJECTED" && (
                <div className="pt-1 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={replyDrafts[comp.id] || ""}
                      onChange={(e) => {
                        setReplyDrafts((prev) => ({ ...prev, [comp.id]: e.target.value }));
                        setReplyError((prev) => {
                          if (!prev[comp.id]) return prev;
                          const next = { ...prev };
                          delete next[comp.id];
                          return next;
                        });
                      }}
                      placeholder={lang === "hi" ? "अपना जवाब लिखें..." : "Add follow-up note..."}
                      className="flex-1 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                    <button
                      type="button"
                      onClick={() => handleReplySubmit(comp.id)}
                      aria-label={lang === "hi" ? "जवाब भेजें" : "Send reply"}
                      className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Send size={12} />
                      <span>{lang === "hi" ? "भेजें" : "Reply"}</span>
                    </button>
                  </div>
                  {replyError[comp.id] && (
                    <p className="text-[11px] font-semibold text-red-600">{replyError[comp.id]}</p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between text-[10px] text-slate-400 pt-1 font-mono">
              <span>
                {lang === "hi" ? "दर्ज तिथि:" : "Reported on"} {comp.createdAt}
              </span>
              <span className={`px-2 py-0.5 rounded border font-bold ${getPriorityBadge(comp.priority)}`}>
                {comp.priority}
              </span>
            </div>
          </div>
        ))}

        {complaints.length === 0 && (
          <div className="p-8 text-center bg-white rounded-3xl border border-slate-200 text-slate-400 text-xs">
            {lang === "hi"
              ? 'कोई समस्या दर्ज नहीं है। मदद के लिए "+ समस्या दर्ज करें" पर क्लिक करें।'
              : 'No issues reported. Click "+ Report Issue" if you need any facility help.'}
          </div>
        )}
      </div>

      {/* NEW COMPLAINT MODAL */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {lang === "hi" ? "नई शिकायत / समस्या दर्ज करें" : "Report Workplace Grievance"}
              </h3>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4 text-xs">
              {formError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-[11px] font-bold text-red-700 flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "श्रेणी *" : "Category *"}
                </label>
                <select
                  value={form.category}
                  onChange={(e) =>
                    setForm({ ...form, category: e.target.value as ComplaintItem["category"] })
                  }
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:bg-white"
                >
                  <option value="Workplace Safety">
                    {lang === "hi" ? "कार्यस्थल सुरक्षा" : "Workplace Safety & Hazards"}
                  </option>
                  <option value="Equipment & Tools">
                    {lang === "hi" ? "उपकरण व मशीन मरम्मत" : "Equipment & Tools Repair"}
                  </option>
                  <option value="Facility / Cleanliness">
                    {lang === "hi" ? "स्वच्छता, पानी व सुविधा" : "Facility, Water & Cleanliness"}
                  </option>
                  <option value="Salary & Payroll">
                    {lang === "hi" ? "वेतन / भुगतान संबंधी" : "Salary & Payroll Discrepancy"}
                  </option>
                  <option value="General Feedback">
                    {lang === "hi" ? "सामान्य सुझाव" : "General Workforce Feedback"}
                  </option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-700">
                    {lang === "hi" ? "प्राथमिकता" : "Priority"}
                  </label>
                  <select
                    value={form.priority}
                    onChange={(e) =>
                      setForm({ ...form, priority: e.target.value as ComplaintItem["priority"] })
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:bg-white"
                  >
                    <option value="LOW">{lang === "hi" ? "कम" : "Low"}</option>
                    <option value="MEDIUM">{lang === "hi" ? "सामान्य" : "Medium"}</option>
                    <option value="HIGH">{lang === "hi" ? "उच्च" : "High"}</option>
                    <option value="URGENT">{lang === "hi" ? "अत्यावश्यक" : "Urgent"}</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700">
                    {lang === "hi" ? "गोपनीयता" : "Visibility"}
                  </label>
                  <select
                    value={form.visibility}
                    onChange={(e) =>
                      setForm({ ...form, visibility: e.target.value as ComplaintItem["visibility"] })
                    }
                    className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:bg-white"
                  >
                    <option value="EMPLOYEE_PRIVATE">
                      {lang === "hi" ? "निजी (सिर्फ प्रबंधन)" : "Private (Management Only)"}
                    </option>
                    <option value="PUBLIC">
                      {lang === "hi" ? "सार्वजनिक (सभी स्टाफ)" : "Public Notice"}
                    </option>
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "संक्षिप्त विषय *" : "Subject Summary *"}
                </label>
                <input
                  type="text"
                  required
                  placeholder={
                    lang === "hi"
                      ? "जैसे: बे 2 में पैकिंग टेप मशीन खराब है"
                      : "e.g. Packing tape dispenser broken in Bay 2"
                  }
                  value={form.subject}
                  onChange={(e) => {
                    setForm({ ...form, subject: e.target.value });
                    setFormError(null);
                  }}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "पूरा विवरण *" : "Detailed Description *"}
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder={
                    lang === "hi"
                      ? "समस्या और दुकान में जगह के बारे में विस्तार से लिखें..."
                      : "Describe the issue, location in shop, and urgency..."
                  }
                  value={form.description}
                  onChange={(e) => {
                    setForm({ ...form, description: e.target.value });
                    setFormError(null);
                  }}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:bg-white leading-relaxed"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 border border-slate-200 text-slate-700 rounded-xl font-semibold cursor-pointer hover:bg-slate-50"
                >
                  {lang === "hi" ? "रद्द करें" : "Cancel"}
                </button>
                <button
                  type="submit"
                  className="flex items-center gap-1.5 px-5 py-2 bg-[#1a73e8] hover:bg-blue-700 text-white rounded-xl font-bold shadow-xs cursor-pointer"
                >
                  <Send size={13} />
                  {lang === "hi" ? "रिपोर्ट भेजें" : "Submit Report"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
