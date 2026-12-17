"use client";

import React, { useState, useEffect } from "react";
import {
  Wallet,
  Plus,
  CheckCircle2,
  Clock,
  XCircle,
  Printer,
  IndianRupee,
  X,
  ArrowDownLeft,
  ArrowUpRight,
} from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { useLanguage } from "@/lib/i18n";
import {
  getCRMStore,
  subscribeToCRMStore,
  applyAdvanceInStore,
  computeEmployeeUnifiedAdvanceDue,
  getLedgerEntrySortMs,
  isLedgerCreditType,
  parseLedgerDateToMs,
  AdvanceRequest,
  LedgerEntry,
  EmployeeItem,
} from "@/lib/store";
import { pushStoreToCloud, pullStoreFromCloud } from "@/lib/syncEngine";

export default function EmployeePayrollPage() {
  const { user } = useAuth();
  const { lang } = useLanguage();
  const empCode = (user?.employee_id || user?.id || "").trim().toUpperCase();
  const empName = user?.full_name || user?.name || "Staff";

  const [employee, setEmployee] = useState<EmployeeItem | null>(null);
  const [myAdvances, setMyAdvances] = useState<AdvanceRequest[]>([]);
  const [myLedger, setMyLedger] = useState<LedgerEntry[]>([]);
  const [workedStats, setWorkedStats] = useState({ fullDays: 0, halfDays: 0, partialDays: 0, overtimeHrs: 0 });

  const [showAdvanceModal, setShowAdvanceModal] = useState(false);
  const [advanceForm, setAdvanceForm] = useState({
    amount: "5000",
    mode: "SALARY_DEDUCTION" as AdvanceRequest["mode"],
    reason: "",
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  useEffect(() => {
    const loadData = () => {
      const store = getCRMStore();
      const foundEmp = (store.employees || []).find(
        (e) => (e.code || "").trim().toUpperCase() === empCode
      );
      setEmployee(foundEmp || null);

      const advs = (store.advances || [])
        .filter((a) => (a.code || "").trim().toUpperCase() === empCode)
        .sort((a, b) => {
          const tB = Number(b._updatedTimestamp) || parseLedgerDateToMs(b.disbursedAt || b.requestedAt);
          const tA = Number(a._updatedTimestamp) || parseLedgerDateToMs(a.disbursedAt || a.requestedAt);
          return tB - tA;
        });
      setMyAdvances(advs);

      const led = (store.ledger || [])
        .filter((l) => (l.employeeCode || "").trim().toUpperCase() === empCode)
        .sort((a, b) => getLedgerEntrySortMs(b) - getLedgerEntrySortMs(a));
      setMyLedger(led);

      const now = new Date();
      const monthName = now.toLocaleDateString("en-US", { month: "short" });
      const yearStr = String(now.getFullYear());
      const monthIsoPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

      const myAtt = (store.attendance || []).filter((a) => {
        if ((a.employeeCode || "").trim().toUpperCase() !== empCode) return false;
        const d = a.date || "";
        return (d.includes(monthName) && d.includes(yearStr)) || d.startsWith(monthIsoPrefix);
      });

      setWorkedStats({
        fullDays: myAtt.filter((a) => a.classification === "FULL_DAY").length,
        halfDays: myAtt.filter((a) => a.classification === "HALF_DAY").length,
        partialDays: myAtt.filter((a) => a.classification === "PARTIAL_DAY").length,
        overtimeHrs: myAtt.reduce((sum, a) => sum + (a.overtimeHours || 0), 0),
      });
    };

    loadData();
    const unsub = subscribeToCRMStore(loadData);
    void pullStoreFromCloud(true).then(() => loadData());
    return () => unsub();
  }, [empCode]);

  const baseSalary = employee?.baseSalary || 0;
  const totalPayableDays = workedStats.fullDays + workedStats.halfDays * 0.5 + workedStats.partialDays * 0.25;
  const estimatedGross = Math.round((baseSalary / 30) * Math.min(30, totalPayableDays));
  const storeForDue = typeof window !== "undefined" ? getCRMStore() : null;
  const outstandingAdvances = storeForDue && empCode ? computeEmployeeUnifiedAdvanceDue(storeForDue, empCode) : 0;
  const netLedgerBalance = myLedger.length > 0 ? myLedger[0].runningBalance : 0;

  const handleAdvanceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const amt = Number(advanceForm.amount);
    if (!amt || amt <= 0) {
      setFormError(lang === "hi" ? "कृपया सही राशि दर्ज करें।" : "Please enter a valid advance amount.");
      return;
    }
    if (amt > 50000) {
      setFormError(lang === "hi" ? "एक बार में अधिकतम ₹50,000 का अग्रिम ही संभव है।" : "Maximum single advance is ₹50,000.");
      return;
    }

    setSubmitting(true);
    applyAdvanceInStore({
      employee: employee?.name || empName,
      code: empCode,
      department: employee?.department || "Operations",
      amount: amt,
      reason: advanceForm.reason.trim() || "Emergency expense",
      mode: advanceForm.mode,
    });

    const synced = await pushStoreToCloud(getCRMStore());
    setSubmitting(false);
    setShowAdvanceModal(false);
    setAdvanceForm({ amount: "5000", mode: "SALARY_DEDUCTION", reason: "" });
    showToast(
      synced
        ? lang === "hi"
          ? `✓ ₹${amt.toLocaleString()} अग्रिम अनुरोध भेजा गया!`
          : `✓ Advance request for ₹${amt.toLocaleString()} submitted!`
        : lang === "hi"
        ? "⚠️ ऑफलाइन सहेजा गया (Sync Pending)।"
        : "⚠️ Saved locally — cloud sync pending."
    );
  };

  return (
    <div className="space-y-5 font-sans pb-12">
      {toastMsg && (
        <div className="fixed top-16 inset-x-4 z-50 max-w-md mx-auto bg-slate-900 text-white px-4 py-3 rounded-2xl shadow-xl border border-slate-700 flex items-center gap-2 text-xs font-bold">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {lang === "hi" ? "मेरा वेतन, अग्रिम व पेस्लिप" : "Salary, Advances & Payslip"}
          </h1>
          <p className="text-xs text-slate-500">
            {employee ? `${employee.name} (${employee.code}) • ${employee.department}` : empCode}
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          aria-label={lang === "hi" ? "पेस्लिप प्रिंट करें" : "Print Payslip"}
          className="w-10 h-10 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 flex items-center justify-center cursor-pointer shrink-0"
          title={lang === "hi" ? "प्रिंट करें" : "Print"}
        >
          <Printer size={16} />
        </button>
      </div>

      {/* Payslip Estimate Card */}
      <div className="bg-gradient-to-br from-slate-900 via-indigo-950 to-slate-900 text-white rounded-3xl p-5 shadow-lg space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
              {lang === "hi" ? "मासिक पेस्लिप सारांश" : "Current Month Payslip Summary"}
            </span>
            <div className="text-3xl font-black font-mono tabular-nums mt-1 flex items-center gap-1">
              <IndianRupee size={22} className="text-emerald-400" />
              <span>{estimatedGross.toLocaleString()}</span>
            </div>
            <p className="text-[11px] text-slate-300 mt-0.5 tabular-nums">
              {lang === "hi" ? "मूल वेतन:" : "Base Salary:"} ₹{baseSalary.toLocaleString()} •{" "}
              {totalPayableDays.toFixed(1)} {lang === "hi" ? "दिन कार्य" : "payable days"}
            </p>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-white/10 flex items-center justify-center text-emerald-400">
            <Wallet size={22} />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-3 border-t border-white/10 text-center tabular-nums">
          <div className="bg-white/5 rounded-2xl p-2">
            <span className="text-[10px] text-slate-400 block">{lang === "hi" ? "पूरे दिन" : "Full Days"}</span>
            <span className="text-sm font-bold font-mono">{workedStats.fullDays}</span>
          </div>
          <div className="bg-white/5 rounded-2xl p-2">
            <span className="text-[10px] text-slate-400 block">{lang === "hi" ? "ओवरटाइम" : "Overtime"}</span>
            <span className="text-sm font-bold font-mono text-emerald-400">+{workedStats.overtimeHrs.toFixed(1)}h</span>
          </div>
          <div className="bg-white/5 rounded-2xl p-2">
            <span className="text-[10px] text-slate-400 block">{lang === "hi" ? "बकाया अग्रिम" : "Advance Due"}</span>
            <span className="text-sm font-bold font-mono text-amber-300">₹{outstandingAdvances.toLocaleString()}</span>
          </div>
        </div>
      </div>

      {/* Advance Requests Section */}
      <div className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900">
            {lang === "hi" ? "मेरे वेतन अग्रिम आवेदन" : "My Advance Requests"}
          </h2>
          <button
            type="button"
            onClick={() => setShowAdvanceModal(true)}
            className="px-3.5 py-2 min-h-[40px] bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Plus size={14} />
            <span>{lang === "hi" ? "अग्रिम मांगें" : "Request Advance"}</span>
          </button>
        </div>

        {myAdvances.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-6">
            {lang === "hi" ? "अभी तक कोई अग्रिम आवेदन नहीं है।" : "No advance requests submitted yet."}
          </p>
        ) : (
          <div className="space-y-2.5">
            {myAdvances.map((adv) => (
              <div
                key={adv.id}
                className="p-3.5 rounded-2xl border border-slate-200/80 bg-slate-50/70 flex items-center justify-between gap-3"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-sm text-slate-900 tabular-nums">
                      ₹{adv.amount.toLocaleString()}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        adv.status === "Disbursed"
                          ? "bg-emerald-100 text-emerald-800"
                          : adv.status === "Rejected"
                          ? "bg-red-100 text-red-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {adv.status === "Disbursed" ? <CheckCircle2 size={10} /> : adv.status === "Rejected" ? <XCircle size={10} /> : <Clock size={10} />}
                      {adv.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 truncate">{adv.reason}</p>
                  <p className="text-[10px] text-slate-400 font-mono">{adv.requestedAt}</p>
                </div>
                {adv.status === "Disbursed" && (
                  <div className="text-right shrink-0">
                    <span className="text-[10px] text-slate-400 block">{lang === "hi" ? "शेष" : "Outstanding"}</span>
                    <span className="font-mono font-bold text-xs text-amber-700 tabular-nums">
                      ₹{(adv.outstanding || 0).toLocaleString()}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Personal Ledger Entries */}
      <div className="bg-white border border-slate-200 rounded-3xl p-4 sm:p-5 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900">
            {lang === "hi" ? "मेरा व्यक्तिगत खाता (Ledger)" : "My Personal Ledger"}
          </h2>
          {myLedger.length > 0 && (
            <span
              className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-bold border ${
                netLedgerBalance >= 0
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-amber-50 text-amber-800 border-amber-200"
              }`}
            >
              {lang === "hi" ? "नेट बैलेंस:" : "Net Bal:"} ₹{netLedgerBalance.toLocaleString()}
            </span>
          )}
        </div>
        {myLedger.length === 0 ? (
          <p className="text-xs text-slate-400 text-center py-6">
            {lang === "hi" ? "कोई खाता लेनदेन दर्ज नहीं है।" : "No ledger transactions recorded yet."}
          </p>
        ) : (
          <div className="space-y-2">
            {myLedger.map((entry) => {
              const isCredit = isLedgerCreditType(entry.type);
              const typeLabel =
                entry.type === "OPENING_ADVANCE_BALANCE"
                  ? lang === "hi"
                    ? "प्रारंभिक अग्रिम बकाया (Opening Advance)"
                    : "Opening Advance Balance"
                  : entry.type === "OPENING_SALARY_PAYABLE"
                  ? lang === "hi"
                    ? "प्रारंभिक बकाया वेतन (Opening Payable)"
                    : "Opening Salary Payable"
                  : entry.type === "ADVANCE_REPAYMENT"
                  ? lang === "hi"
                    ? "अग्रिम कटौती/भुगतान (Repayment)"
                    : "Advance Repaid"
                  : null;
              return (
                <div
                  key={entry.id}
                  className="p-3 rounded-2xl border border-slate-100 bg-slate-50 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                        isCredit ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
                      }`}
                    >
                      {isCredit ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 truncate">{entry.description}</p>
                      <p className="text-[10px] text-slate-400 font-mono">
                        {typeLabel ? `${typeLabel} • ` : ""}{entry.date} • {entry.paymentMode}
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <span className={`font-mono font-bold text-xs ${isCredit ? "text-emerald-700" : "text-amber-700"}`}>
                      {isCredit ? "+" : "-"}₹{entry.amount.toLocaleString()}
                    </span>
                    <span className="block text-[10px] text-slate-400 font-mono">
                      Bal: ₹{entry.runningBalance.toLocaleString()}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Advance Request Modal */}
      {showAdvanceModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900">
                {lang === "hi" ? "वेतन अग्रिम आवेदन" : "Request Salary Advance"}
              </h3>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setShowAdvanceModal(false)}
                className="w-9 h-9 rounded-full text-slate-400 hover:bg-slate-100 flex items-center justify-center cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAdvanceSubmit} className="space-y-4 text-xs">
              {formError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-red-700 font-semibold">
                  {formError}
                </div>
              )}

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "राशि (₹) *" : "Amount (₹) *"}
                </label>
                <input
                  type="number"
                  min={500}
                  max={50000}
                  required
                  value={advanceForm.amount}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, amount: e.target.value })}
                  className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-base font-bold font-mono"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "चुकौती माध्यम" : "Repayment Mode"}
                </label>
                <select
                  value={advanceForm.mode}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, mode: e.target.value as AdvanceRequest["mode"] })}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium"
                >
                  <option value="SALARY_DEDUCTION">{lang === "hi" ? "वेतन से कटौती" : "Salary Deduction"}</option>
                  <option value="INSTALLMENTS">{lang === "hi" ? "मासिक किस्तें" : "Monthly Installments"}</option>
                  <option value="CASH">{lang === "hi" ? "नकद वापसी" : "Cash Settlement"}</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700">
                  {lang === "hi" ? "कारण" : "Reason"}
                </label>
                <textarea
                  rows={2}
                  value={advanceForm.reason}
                  onChange={(e) => setAdvanceForm({ ...advanceForm, reason: e.target.value })}
                  placeholder={lang === "hi" ? "आवश्यकता का कारण..." : "Brief reason..."}
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdvanceModal(false)}
                  className="px-4 py-2.5 border border-slate-200 rounded-xl font-semibold cursor-pointer"
                >
                  {lang === "hi" ? "रद्द करें" : "Cancel"}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold cursor-pointer"
                >
                  {submitting ? "..." : lang === "hi" ? "अनुरोध भेजें" : "Submit Request"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
