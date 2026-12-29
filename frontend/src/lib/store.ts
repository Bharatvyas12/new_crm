"use client";
import restoredOrdersData from "./restoredOrders.json";


// SINGLE DEVICE SESSION LOCK ENGINE
export const registerActiveSessionInStore = (
  data: {
    employeeCode: string;
    employeeName: string;
    deviceName?: string;
    deviceId?: string;
    sessionId?: string;
  },
  options?: { skipCloudPush?: boolean }
): ActiveSessionItem => {
  const store = getCRMStore();
  if (!store.activeSessions) store.activeSessions = {};

  const canonicalCode = (data.employeeCode || "").trim().toUpperCase();
  const sessionId = data.sessionId || `sess_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
  const sessionItem: ActiveSessionItem = {
    sessionId,
    employeeCode: canonicalCode || data.employeeCode,
    employeeName: data.employeeName,
    deviceName: data.deviceName || "Mobile Phone",
    deviceId: data.deviceId,
    loginTimestamp: Date.now(),
    lastPingTimestamp: Date.now(),
    loggedInAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };

  if (canonicalCode) {
    store.activeSessions[canonicalCode] = sessionItem;
  } else {
    store.activeSessions[data.employeeCode] = sessionItem;
  }

  saveCRMStore(store, { skipCloudPush: options?.skipCloudPush });
  return sessionItem;
};

export const clearActiveSessionInStore = (
  employeeCode: string,
  options?: { skipCloudPush?: boolean }
) => {
  if (!employeeCode) return;
  const store = getCRMStore();
  if (!store.activeSessions) return;
  const norm = employeeCode.trim().toUpperCase();
  for (const key of Object.keys(store.activeSessions)) {
    if (key.trim().toUpperCase() === norm) {
      delete store.activeSessions[key];
    }
  }
  saveCRMStore(store, { skipCloudPush: options?.skipCloudPush });
};

// Internal helper to update shift activity timestamp within an active store mutation
const _touchShiftActivityOnStore = (
  store: CRMStoreData,
  employeeCodeOrName: string,
  description: string
) => {
  if (!employeeCodeOrName) return;
  let shift = findActiveShiftInStore(store, employeeCodeOrName, employeeCodeOrName);
  if (!shift && store.employees) {
    const cleanTarget = employeeCodeOrName.trim().toLowerCase();
    const matchedEmp = store.employees.find(
      (e) =>
        (e.code || "").trim().toLowerCase() === cleanTarget ||
        (e.name || "").trim().toLowerCase() === cleanTarget
    );
    if (matchedEmp) {
      shift = findActiveShiftInStore(store, matchedEmp.code, matchedEmp.name);
    }
  }
  if (!shift || !isShiftForToday(shift)) return;
  shift.lastActivityTimestamp = Date.now();
  shift.lastActivityDescription = description;
};

// Touch employee activity timestamp for Proof-of-Work tracking
export const touchEmployeeActivityInStore = (
  employeeCode: string,
  description: string,
  location?: { lat: number; lng: number; acc?: number }
) => {
  if (!employeeCode) return;
  const store = getCRMStore();
  const shift = findActiveShiftInStore(store, employeeCode);
  if (!shift) return;

  shift.lastActivityTimestamp = Date.now();
  shift.lastActivityDescription = description;
  if (location && typeof location.lat === "number" && typeof location.lng === "number") {
    shift.latitude = location.lat;
    shift.longitude = location.lng;
    if (location.acc) shift.accuracyM = location.acc;
  }

  saveCRMStore(store);
};

// Check for Inactive on Duty staff (e.g. 2+ hours with no actions)
export interface InactiveStaffItem {
  employeeCode: string;
  employeeName: string;
  department: string;
  checkInTime: string;
  inactiveMinutes: number;
  lastActivityDescription: string;
  latitude?: number;
  longitude?: number;
  distanceM?: number;
}

export const getInactiveStaffList = (store: CRMStoreData, thresholdHours: number = 2): InactiveStaffItem[] => {
  const list: InactiveStaffItem[] = [];
  const now = Date.now();
  const thresholdMs = thresholdHours * 60 * 60 * 1000;

  if (!store.activeShifts) return list;

  const todayStr = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const processedCodes = new Set<string>();

  Object.values(store.activeShifts).forEach((shift) => {
    if (!shift || !shift.employeeCode || processedCodes.has(shift.employeeCode)) return;
    processedCodes.add(shift.employeeCode);

    if (shift.date === todayStr && shift.shiftState === "ACTIVE") {
      const lastActionTs = shift.lastActivityTimestamp || shift.checkInTimestamp;
      const diffMs = now - lastActionTs;
      if (diffMs >= thresholdMs) {
        list.push({
          employeeCode: shift.employeeCode,
          employeeName: shift.employeeName,
          department: shift.department,
          checkInTime: shift.checkInTime,
          inactiveMinutes: Math.floor(diffMs / (1000 * 60)),
          lastActivityDescription: shift.lastActivityDescription || "Check-In",
          latitude: shift.latitude,
          longitude: shift.longitude,
          distanceM: shift.distanceM,
        });
      }
    }
  });

  return list;
};

// Centralized Reactive Client Store with Real-Time Cross-Device Cloud Sync
// Dynamic imports used below to prevent circular dependency


export interface ShopSettings {
  shopName: string;
  ownerName: string;
  phone: string;
  email: string;
  address: string;
  latitude: number;
  longitude: number;
  geofenceRadiusM: number;
  shiftStart: string;
  shiftEnd: string;
  requiredDailyHours: number;
  allowedBreakMinutes?: number;
  gracePeriodMinutes: number;
  qrRotationSeconds: number;
  lastUpdated: string;
}

export interface EmployeeItem {
  id: string;
  code: string;
  name: string;
  email: string;
  department: string;
  designation: string;
  type: string;
  status: "Active" | "Inactive";
  joined: string;
  phone: string;
  initialPassword?: string;
  baseSalary: number;
  bankAccount?: string;
  bankIfsc?: string;
  upiId?: string;
  emergencyContact?: string;
  address?: string;
  casualLeaves: number;
  sickLeaves: number;
}

export type Employee = EmployeeItem;

export interface AdvanceRequest {
  id: string;
  employeeId: string;
  employee: string;
  code: string;
  department: string;
  amount: number;
  outstanding: number;
  reason: string;
  mode: "SALARY_DEDUCTION" | "INSTALLMENTS" | "CASH";
  status: "Pending Approval" | "Disbursed" | "Rejected";
  requestedAt: string;
  disbursedAt?: string;
  _updatedTimestamp?: number;
}

export interface LedgerEntry {
  id: string;
  employeeName: string;
  employeeCode: string;
  type:
    | "ADVANCE_DISBURSEMENT"
    | "ADVANCE_REPAYMENT"
    | "SALARY_CREDIT"
    | "BONUS_INCENTIVE"
    | "DEDUCTION_PENALTY"
    | "EXPENSE_REIMBURSEMENT"
    | "OPENING_ADVANCE_BALANCE"
    | "OPENING_SALARY_PAYABLE";
  amount: number;
  paymentMode: "Cash" | "Bank Transfer" | "UPI" | "Salary Deduction";
  referenceNo?: string;
  description: string;
  date: string;
  runningBalance: number;
  timestampMs?: number;
  settledAdvanceIds?: string[];
  payrollMonthKey?: string;
}

export interface OrderItem {
  id: string;
  orderCode: string;
  customerName: string;
  phone: string;
  address?: string;
  itemsCount: number;
  itemsDescription?: string;
  priority?: "Normal" | "High" | "Urgent";
  receiptPhoto?: string;
  receiptPhotos?: string[];
  status: "Draft" | "Broadcasted" | "Claimed" | "Packing" | "Packed" | "Ready" | "In Transit" | "Delivered" | "Cancelled";
  packedBy?: string;
  packedAt?: string;
  deliveryMode?: "DRIVER" | "CUSTOMER_PICKUP";
  assignedDriverName?: string;
  assignedDriverCode?: string;
  assignedDriverPhone?: string;
  assignedVehicleNumber?: string;
  inTransitAt?: string;
  handoverToCustomerAt?: string;
  deliveryNotes?: string;
  claimedBy?: string;
  claimedAt?: string;
  deliveredAt?: string;
  podPhoto?: string;
  podSignature?: string;
  notes?: string;
  created: string;
  broadcastTarget?: "ALL" | "SPECIFIC";
  assignedToCode?: string;
  assignedToName?: string;
  createdByName?: string;
  createdByRole?: "ADMIN" | "EMPLOYEE";
  isDeleted?: boolean;
  _createdTimestamp?: number;
  _updatedTimestamp?: number;
  updatedAt?: string;
  _localPendingSync?: boolean;
}

export interface AttendanceRecord {
  id: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  date: string;
  checkIn: string;
  checkOut: string;
  workedHours: number;
  overtimeHours: number;
  classification: "FULL_DAY" | "HALF_DAY" | "PARTIAL_DAY" | "ABSENT";
  status: "Present" | "Late" | "Absent" | "On Break";
  distanceM: number;
}

export interface CorrectionItem {
  id: string;
  employee: string;
  code: string;
  department: string;
  date: string;
  originalTime: string;
  requestedTime: string;
  reason: string;
  status: "Pending" | "Approved" | "Rejected";
  submittedAt: string;
  _updatedTimestamp?: number;
}

export interface LeaveRequest {
  id: string;
  employeeName: string;
  employeeCode: string;
  department: string;
  leaveType: "Casual Leave" | "Sick Leave" | "Unpaid Leave" | "Emergency Leave";
  startDate: string;
  endDate: string;
  period: "FULL_DAY" | "FIRST_HALF" | "SECOND_HALF";
  days: number;
  reason: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  appliedAt: string;
  balanceRemaining: number;
  totalEntitlement: number;
  _updatedTimestamp?: number;
}

export interface ComplaintComment {
  author: string;
  role: "ADMIN" | "EMPLOYEE";
  text: string;
  time: string;
  isInternal?: boolean;
}

export interface ComplaintItem {
  id: string;
  category: "Workplace Safety" | "Equipment & Tools" | "Salary & Payroll" | "Facility / Cleanliness" | "Work Conditions" | "General Feedback";
  subject: string;
  description: string;
  raisedBy: string;
  employeeCode: string;
  department: string;
  visibility: "EMPLOYEE_PRIVATE" | "PUBLIC" | "ADMIN_ONLY";
  priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
  status: "OPEN" | "UNDER_INVESTIGATION" | "RESOLVED" | "REJECTED";
  createdAt: string;
  comments: ComplaintComment[];
  _updatedTimestamp?: number;
}

export interface TaskItem {
  id: string;
  title: string;
  description?: string;
  priority: "Normal" | "High" | "Urgent";
  status: "Assigned" | "In Progress" | "Submitted" | "Completed";
  due: string;
  assignee: string;
  assigneeCode?: string;
  created: string;
  evidenceNote?: string;
  evidenceFile?: string;
  evidenceFiles?: string[];
  revisionRequested?: boolean;
  _updatedTimestamp?: number;
}

export interface ActiveSessionItem {
  sessionId: string;
  employeeCode: string;
  employeeName: string;
  deviceName?: string;
  deviceId?: string;
  loginTimestamp: number;
  lastPingTimestamp: number;
  loggedInAt?: string;
  lastSeenAt?: string;
  lastLocation?: {
    lat: number;
    lng: number;
    accuracy?: number;
    capturedAt?: string;
  };
}

export interface LocationRequestItem {
  requestId: string;
  employeeCode: string;
  requestedBy?: string;
  requestedAt: string;
  requestedTimestamp: number;
  status: "PENDING" | "COMPLETED" | "FAILED" | "TIMEOUT";
  errorMessage?: string;
  respondedAt?: string;
}

export interface LocationResponseItem {
  requestId?: string;
  employeeCode: string;
  lat: number;
  lng: number;
  accuracy?: number | null;
  capturedAt: string;
  respondedTimestamp: number;
  source?: string;
}

export interface ActiveShiftState {
  employeeCode: string;
  employeeName: string;
  department: string;
  shiftState: "NOT_STARTED" | "ACTIVE" | "ON_BREAK" | "COMPLETED";
  checkInTime: string;
  checkInTimestamp: number;
  checkOutTime?: string;
  checkOutTimestamp?: number;
  breakStartedAt?: number;
  breakStartTime?: string;
  breakEndTime?: string;
  totalBreakSeconds: number;
  date: string;
  distanceM: number;
  verifiedViaQR?: boolean;
  latitude?: number;
  longitude?: number;
  accuracyM?: number;
  lastActivityTimestamp?: number;
  lastActivityDescription?: string;
  reopenedTimestamp?: number;
  _updatedTimestamp?: number;
}

export interface RoleItem {
  id: string;
  name: string;
  description: string;
  isAdmin: boolean;
  usersCount: number;
  permissions: string[];
}

export const initialRoles: RoleItem[] = [
  {
    id: "1",
    name: "ADMIN",
    description: "Super Administrator with full, unrestricted authority across all operations, financial ledgers, and configurations.",
    isAdmin: true,
    usersCount: 1,
    permissions: ["*"],
  },
  {
    id: "2",
    name: "SUPERVISOR",
    description: "Shift operations lead responsible for monitoring attendance, assigning operational tasks, broadcasting orders, and approving leaves.",
    isAdmin: false,
    usersCount: 3,
    permissions: [
      "attendance.read.all",
      "attendance.qr.generate",
      "attendance.corrections.approve",
      "orders.read.all",
      "orders.broadcast",
      "orders.edit",
      "tasks.create",
      "tasks.review",
      "leaves.read.all",
      "leaves.approve",
    ],
  },
  {
    id: "3",
    name: "EMPLOYEE",
    description: "Standard field and shop floor workforce member with self-service attendance, order pool claiming, order broadcasting, and task execution.",
    isAdmin: false,
    usersCount: 18,
    permissions: [
      "attendance.checkin.self",
      "orders.claim",
      "orders.read.self",
      "orders.broadcast",
      "tasks.read.self",
      "tasks.submit.self",
      "leaves.apply.self",
      "ledger.read.self",
    ],
  },
  {
    id: "4",
    name: "ACCOUNTS_LEAD",
    description: "Finance and accounts officer handling double-entry advance disbursements, bonus postings, and monthly payroll processing.",
    isAdmin: false,
    usersCount: 2,
    permissions: [
      "attendance.read.all",
      "ledger.read.all",
      "ledger.post_entry",
      "payroll.run",
      "payroll.approve",
      "leaves.read.all",
    ],
  },
  {
    id: "5",
    name: "DISPATCH_MANAGER",
    description: "Logistics coordinator focused on customer order intake, dispatching, driver assignment, and delivery proof verification.",
    isAdmin: false,
    usersCount: 2,
    permissions: [
      "orders.read.all",
      "orders.broadcast",
      "orders.edit",
      "orders.pod.verify",
      "attendance.read.all",
    ],
  },
];

export interface CRMStoreData {
  settings: ShopSettings;
  employees: EmployeeItem[];
  advances: AdvanceRequest[];
  ledger: LedgerEntry[];
  orders: OrderItem[];
  tasks: TaskItem[];
  attendance: AttendanceRecord[];
  activeShifts: Record<string, ActiveShiftState>;
  activeSessions?: Record<string, ActiveSessionItem>;
  locationRequests?: Record<string, LocationRequestItem>;
  locationResponses?: Record<string, LocationResponseItem>;
  corrections: CorrectionItem[];
  leaves: LeaveRequest[];
  complaints: ComplaintItem[];
  roles: RoleItem[];
  auditLogs?: AuditLogEntry[];
  deletedOrderIds?: string[];
  deletedTaskIds?: string[];
  _redactedForActor?: string;
}

export interface AuditLogEntry {
  id: string;
  actor: string;
  category: string;
  action: string;
  entity: string;
  entityType?: string;
  entityId?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip: string;
  details: string;
  prevHash?: string;
  entryHash?: string;
  timestamp: string;
  createdAt?: string;
}

// Clean baseline store data for clean real-time operational use
export const cleanBaselineStore: CRMStoreData = {
  settings: {
    shopName: "Mahesh Enterprises (Tata Tiscon)",
    ownerName: "somesh sharma",
    phone: "9214843291",
    email: "somesh9497@gmail.com",
    address: "near tehsil office , kuchaman road , parbatsar 341512",
    latitude: 26.893062,
    longitude: 74.76912,
    geofenceRadiusM: 10,
    shiftStart: "08:00",
    shiftEnd: "20:00",
    requiredDailyHours: 12,
    allowedBreakMinutes: 60,
    gracePeriodMinutes: 20,
    qrRotationSeconds: 45,
    lastUpdated: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
  },
  activeShifts: {},
  activeSessions: {},
  locationRequests: {},
  locationResponses: {},
  employees: [
      {
          "id": "1",
          "code": "ADMIN001",
          "name": "System Administrator",
          "email": "admin@crm.com",
          "department": "Management",
          "designation": "Administrator",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 01, 2026",
          "phone": "9999999999",
          "initialPassword": "admin123",
          "baseSalary": 75000,
          "bankAccount": "987654321098",
          "bankIfsc": "HDFC0001234",
          "upiId": "admin@okhdfc",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "2",
          "code": "E001",
          "name": "Bharat vyas",
          "email": "bharat1@crm.com",
          "department": "Operations",
          "designation": "Supervisor",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 06, 2026",
          "phone": "08005567626",
          "initialPassword": "Emp@2026",
          "baseSalary": 35000,
          "bankAccount": "112233445566",
          "bankIfsc": "SBIN0004321",
          "upiId": "bharat@oksbi",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791725684341",
          "code": "E002",
          "name": "somesh sharma",
          "email": "somesh9497@gmail.com",
          "department": "Operations",
          "designation": "Supervisor",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 11, 2026",
          "phone": "7878999502",
          "initialPassword": "Emp@2026",
          "baseSalary": 10,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791724305953",
          "code": "E010",
          "name": "DASHRATH SINGH",
          "email": "pbcpbc8066@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 11, 2026",
          "phone": "8003037662",
          "initialPassword": "Dashrath@1234",
          "baseSalary": 15500,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791724537706",
          "code": "E009",
          "name": "Shiv prasad gaur",
          "email": "shivasharmapbc@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 11, 2026",
          "phone": "6350026162",
          "initialPassword": "Dalpat@1234",
          "baseSalary": 15000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791725001655",
          "code": "E008",
          "name": "yashwant prajapat",
          "email": "yash6094raj@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 11, 2026",
          "phone": "9587292722",
          "initialPassword": "Yashwant@1234",
          "baseSalary": 20000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791725535511",
          "code": "E004",
          "name": "Sunil kachawa",
          "email": "ajjukachchhawa@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 11, 2026",
          "phone": "7790907655",
          "initialPassword": "Sunil@1234",
          "baseSalary": 15500,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1791797390214",
          "code": "EMPPAS15",
          "name": "daulat malakara",
          "email": "daulat2256@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 12, 2026",
          "phone": "8949947250",
          "initialPassword": "Emp@2026",
          "baseSalary": 16500,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792064000053",
          "code": "R001",
          "name": "RAHUL NAYAK",
          "email": "RAHUL@GMAIL.COM",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 15, 2026",
          "phone": "—",
          "initialPassword": "Emp@2026",
          "baseSalary": 15000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792064404787",
          "code": "EMP09",
          "name": "LAL CHAND",
          "email": "LAL@GMAIL.COM",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 15, 2026",
          "phone": "—",
          "initialPassword": "Emp@2026",
          "baseSalary": 28000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792064480091",
          "code": "EMP20",
          "name": "SHAITAN",
          "email": "SHAITAN@GMAIL.COM",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 15, 2026",
          "phone": "—",
          "initialPassword": "Emp@2026",
          "baseSalary": 28000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792067186918",
          "code": "EMP30",
          "name": "DINESH",
          "email": "DINU@GMAIL.COM",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 15, 2026",
          "phone": "—",
          "initialPassword": "Emp@2026",
          "baseSalary": 28000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792137600076",
          "code": "EMP50",
          "name": "Pawan kumar",
          "email": "pawan@gmail.com",
          "department": "Operations",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 16, 2026",
          "phone": "—",
          "initialPassword": "Emp@2026",
          "baseSalary": 28000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      },
      {
          "id": "1792210088389",
          "code": "EMP035",
          "name": "Tikam banjara",
          "email": "tikambanjara375@gmail.com",
          "department": "Delivery",
          "designation": "Staff",
          "type": "Full Time",
          "status": "Active",
          "joined": "Oct 17, 2026",
          "phone": "9157358865",
          "initialPassword": "Emp@2026",
          "baseSalary": 28000,
          "bankAccount": "",
          "bankIfsc": "",
          "upiId": "",
          "casualLeaves": 12,
          "sickLeaves": 8
      }
  ],
  advances: [],
  ledger: [],
  orders: (restoredOrdersData || []) as OrderItem[],
  tasks: [],
  attendance: [
    {
      id: "att-E001-2026-11-13",
      employeeCode: "E001",
      employeeName: "Bharat vyas",
      department: "Operations",
      date: "Nov 13, 2026",
      checkIn: "13:35",
      checkOut: "19:00",
      workedHours: 5.4,
      overtimeHours: 0,
      classification: "HALF_DAY",
      status: "Present",
      distanceM: 10,
    }
  ],
  corrections: [],
  leaves: [],
  complaints: [],
  roles: initialRoles,
  auditLogs: [],
  deletedOrderIds: [],
};

export const OFFICIAL_STAFF_CODES = new Set([
  "ADMIN001",
  "E001",
  "E002",
  "E010",
  "E009",
  "E008",
  "E004",
  "EMPPAS15",
  "R001",
  "EMP09",
  "EMP20",
  "EMP30",
  "EMP50",
  "EMP035",
]);

export const STORAGE_KEY = "wcrm_unified_store_v5";
export const DELETED_ORDERS_KEY = "wcrm_deleted_order_ids";

export const getDeletedOrderIds = (): Set<string> => {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = localStorage.getItem(DELETED_ORDERS_KEY);
    if (raw) return new Set(JSON.parse(raw));
  } catch {}
  return new Set();
};

let _cachedStoreRaw: string | null = null;
let _cachedDeletedRaw: string | null = null;
let _cachedDayKey: string | null = null;
let _cachedStoreResult: CRMStoreData | null = null;
let _legacyKeysCleaned = false;

export const invalidateCRMStoreCache = () => {
  _cachedStoreRaw = null;
  _cachedDeletedRaw = null;
  _cachedDayKey = null;
  _cachedStoreResult = null;
};

export const addDeletedOrderId = (orderId: string) => {
  if (typeof window === "undefined" || !orderId) return;
  try {
    invalidateCRMStoreCache();
    const set = getDeletedOrderIds();
    set.add(orderId);
    const arr = Array.from(set).slice(-500);
    localStorage.setItem(DELETED_ORDERS_KEY, JSON.stringify(arr));
  } catch {}
};

export const getCRMStore = (): CRMStoreData => {
  if (typeof window === "undefined") return cleanBaselineStore;
  try {
    // Purge deprecated v1, v2 and v3 test caches once per page load
    if (!_legacyKeysCleaned) {
      _legacyKeysCleaned = true;
      ["wcrm_unified_store_v1", "wcrm_unified_store_v2", "wcrm_unified_store_v3", "wcrm_unified_store_v4", "wcrm_store_version", "wcrm_store_version_v3", "wcrm_store_version_v4", "wcrm_store_updated_at", "wcrm_store_updated_at_v3", "wcrm_store_updated_at_v4"].forEach((k) => {
        if (localStorage.getItem(k)) localStorage.removeItem(k);
      });
    }

    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      invalidateCRMStoreCache();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cleanBaselineStore));
      return cleanBaselineStore;
    }

    const deletedRaw = localStorage.getItem(DELETED_ORDERS_KEY) || "";
    const dayKey = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
    if (
      _cachedStoreResult &&
      _cachedStoreRaw === raw &&
      _cachedDeletedRaw === deletedRaw &&
      _cachedDayKey === dayKey &&
      typeof structuredClone === "function"
    ) {
      return structuredClone(_cachedStoreResult);
    }

    const parsed = JSON.parse(raw);
    const deletedSet = getDeletedOrderIds();
    if (Array.isArray(parsed.deletedOrderIds)) {
      parsed.deletedOrderIds.forEach((id: string) => deletedSet.add(id));
    }
    const rawOrders = parsed.orders || [];
    const filteredOrders = rawOrders.filter(
      (o: any) => o && o.id && !deletedSet.has(o.id) && !o.isDeleted
    );

        // Merge baseline 138 orders with local orders so historical data is NEVER lost on any device!
    const baselineOrders = (cleanBaselineStore.orders || []) as OrderItem[];
    const orderMap = new Map<string, OrderItem>();
    baselineOrders.forEach((o: OrderItem) => {
      if (o && o.id && !deletedSet.has(o.id) && !o.isDeleted) {
        orderMap.set(o.id, o);
      }
    });
    filteredOrders.forEach((o: any) => {
      if (o && o.id && !deletedSet.has(o.id) && !o.isDeleted) {
        orderMap.set(o.id, { ...orderMap.get(o.id), ...o });
      }
    });
    const effectiveOrders = Array.from(orderMap.values());

    const rawEmployees = (Array.isArray(parsed.employees) && parsed.employees.length > 0)
      ? parsed.employees
      : cleanBaselineStore.employees;
    const sanitizedEmployees = rawEmployees.filter(
      (e: any) => e && e.code && OFFICIAL_STAFF_CODES.has((e.code || "").toUpperCase())
    );
    const effectiveEmployees = sanitizedEmployees.length >= 1 ? sanitizedEmployees : cleanBaselineStore.employees;

    const result = {
      ...cleanBaselineStore,
      ...parsed,
      activeShifts: parsed.activeShifts || {},
      activeSessions: parsed.activeSessions || {},
      locationRequests: parsed.locationRequests || {},
      locationResponses: parsed.locationResponses || {},
      orders: effectiveOrders,
      tasks: (parsed.tasks && parsed.tasks.length > 0) ? parsed.tasks : (cleanBaselineStore.tasks || []),
      attendance: (() => {
        const baselineAtt = (cleanBaselineStore.attendance || []) as AttendanceRecord[];
        const attMap = new Map<string, AttendanceRecord>();
        baselineAtt.forEach((a) => {
          const key = `${(a.employeeCode || "").trim().toLowerCase()}_${(a.date || "").trim()}`;
          attMap.set(key, a);
        });
        (parsed.attendance || []).forEach((a: any) => {
          if (a && (a.employeeCode || a.employeeName) && a.date) {
            const key = `${(a.employeeCode || a.employeeName || "").trim().toLowerCase()}_${(a.date || "").trim()}`;
            attMap.set(key, { ...attMap.get(key), ...a });
          }
        });

        // AUTO-HYDRATE: If parsed.activeShifts has any active shift from today, ensure a matching attendance record exists!
        const parsedShifts = parsed.activeShifts || {};
        const todayStr = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
        Object.values(parsedShifts).forEach((s: any) => {
          if (!s || typeof s !== "object") return;
          if (!isShiftForToday(s)) return;
          if (s.shiftState === "ACTIVE" || s.shiftState === "ON_BREAK") {
            const key = `${(s.employeeCode || "").trim().toLowerCase()}_${todayStr}`;
            if (!attMap.has(key) || attMap.get(key)?.status !== "Present") {
              attMap.set(key, {
                id: `att-live-${s.employeeCode}`,
                employeeCode: s.employeeCode,
                employeeName: s.employeeName,
                department: s.department || "Operations",
                date: todayStr,
                checkIn: s.checkInTime || "—",
                checkOut: "—",
                workedHours: 0,
                overtimeHours: 0,
                classification: "PARTIAL_DAY",
                status: s.shiftState === "ON_BREAK" ? ("On Break" as any) : "Present",
                distanceM: s.distanceM || 10,
              });
            }
          }
        });

        return Array.from(attMap.values());
      })(),
      corrections: parsed.corrections || [],
      complaints: parsed.complaints || [],
      advances: parsed.advances || [],
      leaves: parsed.leaves || [],
      ledger: parsed.ledger || [],
      employees: effectiveEmployees,
      settings: (() => {
        const rawSettings = { ...cleanBaselineStore.settings, ...(parsed.settings || {}) };
        if (rawSettings.latitude === 26.9124 || !rawSettings.latitude) {
          rawSettings.latitude = 26.893062;
          rawSettings.longitude = 74.76912;
          rawSettings.address = "near tehsil office , kuchaman road , parbatsar 341512";
          rawSettings.shopName = "Mahesh Enterprises (Tata Tiscon)";
          rawSettings.ownerName = "somesh sharma";
          rawSettings.phone = "9214843291";
        }
        if (rawSettings.geofenceRadiusM === 250 || !rawSettings.geofenceRadiusM) {
          rawSettings.geofenceRadiusM = 10;
        }
        return rawSettings;
      })(),
      roles: parsed.roles || cleanBaselineStore.roles,
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      deletedOrderIds: Array.from(deletedSet),
    };

    if (filteredOrders.length === 0 && (cleanBaselineStore.orders || []).length > 0) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
      } catch {}
    }

    _cachedStoreRaw = localStorage.getItem(STORAGE_KEY);
    _cachedDeletedRaw = deletedRaw;
    _cachedDayKey = dayKey;
    _cachedStoreResult = result;

    return typeof structuredClone === "function" ? structuredClone(result) : result;
  } catch (err) {
    console.error("Failed to load store:", err);
    return cleanBaselineStore;
  }
};

export const saveCRMStore = (
  data: CRMStoreData,
  options?: { deletedTaskIds?: string[]; deletedOrderIds?: string[]; skipCloudPush?: boolean }
) => {
  if (typeof window === "undefined") return;
  try {
    const deletedSet = getDeletedOrderIds();
    if (options?.deletedOrderIds) {
      options.deletedOrderIds.forEach((id) => deletedSet.add(id));
    }
    if (Array.isArray(data.deletedOrderIds)) {
      data.deletedOrderIds.forEach((id) => deletedSet.add(id));
    }
    const allDeleted = Array.from(deletedSet);
    data.deletedOrderIds = allDeleted;

    // Filter out deleted orders from data.orders
    if (Array.isArray(data.orders)) {
      data.orders = data.orders.filter(
        (o) => o && o.id && !deletedSet.has(o.id) && !o.isDeleted
      );
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    invalidateCRMStoreCache();
    window.dispatchEvent(new Event("wcrm_store_updated"));

    // Broadcast across all open browser tabs and windows
    if (typeof BroadcastChannel !== "undefined") {
      try {
        const bc = new BroadcastChannel("wcrm_sync_channel");
        bc.postMessage({ type: "SYNC", timestamp: Date.now() });
        bc.close();
      } catch (e) {}
    }

    // Push asynchronously to the cloud backend for cross-device sync
    if (!options?.skipCloudPush) {
      import("./syncEngine")
        .then((mod) => {
          if (typeof mod?.pushStoreToCloud === "function") {
            return mod.pushStoreToCloud(data, {
              deletedTaskIds: options?.deletedTaskIds,
              deletedOrderIds: allDeleted,
            });
          }
          return false;
        })
        .catch(() => {});
    }
  } catch (err) {
    console.error("Failed to save store:", err);
  }
};

export const resetCRMStoreToClean = () => {
  if (typeof window === "undefined") return cleanBaselineStore;
  saveCRMStore(cleanBaselineStore);
  return cleanBaselineStore;
};

// Cross-tab & Cross-Device Reactive Store Subscription Listener
export const subscribeToCRMStore = (callback: () => void): (() => void) => {
  if (typeof window === "undefined") return () => {};

  // Initialize cloud background synchronization
  import("./syncEngine").then((mod) => mod.initCloudSync());

  const handleCustom = () => {
    callback();
  };

  const handleStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || !e.key) {
      callback();
    }
  };

  window.addEventListener("wcrm_store_updated", handleCustom);
  window.addEventListener("storage", handleStorage);

  let bc: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      bc = new BroadcastChannel("wcrm_sync_channel");
      bc.onmessage = () => {
        callback();
      };
    } catch (e) {}
  }

  return () => {
    window.removeEventListener("wcrm_store_updated", handleCustom);
    window.removeEventListener("storage", handleStorage);
    if (bc) {
      try {
        bc.close();
      } catch (e) {}
    }
  };
};

// ADVANCE ACTIONS
export const disburseAdvanceInStore = (advanceId: string): { success: boolean; message: string } => {
  const store = getCRMStore();
  const advance = store.advances.find((a) => a.id === advanceId);
  if (!advance) return { success: false, message: "Advance record not found" };

  const nowMs = Date.now();
  advance.status = "Disbursed";
  advance.outstanding = Number(advance.outstanding) > 0 ? Number(advance.outstanding) : Number(advance.amount) || 0;
  advance.disbursedAt = new Date(nowMs).toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  advance._updatedTimestamp = nowMs;

  const newEntry: LedgerEntry = {
    id: `led-${nowMs}`,
    employeeName: advance.employee,
    employeeCode: advance.code,
    type: "ADVANCE_DISBURSEMENT",
    amount: Number(advance.amount) || 0,
    paymentMode: advance.mode === "CASH" ? "Cash" : "Salary Deduction",
    referenceNo: `ADV-${Math.random().toString(36).substring(2, 6).toUpperCase()}`,
    description: `Advance Disbursed: ${advance.reason} (${advance.mode})`,
    date: advance.disbursedAt,
    runningBalance: 0,
    timestampMs: nowMs,
    settledAdvanceIds: [advance.id],
  };

  store.ledger = [newEntry, ...(store.ledger || [])];
  recalculateEmployeeLedgerBalances(store, advance.code);
  saveCRMStore(store);

  return {
    success: true,
    message: `✓ ₹${advance.amount.toLocaleString()} advance disbursed to ${advance.employee} and auto-posted to Ledger!`,
  };
};

export const submitCorrectionInStore = (data: {
  employeeName: string;
  employeeCode: string;
  department?: string;
  date: string;
  requestedTime: string;
  reason: string;
}) => {
  const store = getCRMStore();
  const newCorr: CorrectionItem = {
    id: `corr-${Date.now()}`,
    employee: data.employeeName,
    code: data.employeeCode,
    department: data.department || "Operations",
    date: data.date,
    originalTime: "Missing / Incomplete",
    requestedTime: data.requestedTime,
    reason: data.reason,
    status: "Pending",
    submittedAt: "Just now",
    _updatedTimestamp: Date.now(),
  };
  store.corrections = [newCorr, ...(store.corrections || [])];
  saveCRMStore(store);
  return newCorr;
};

export const updateCorrectionStatusInStore = (
  correctionId: string,
  newStatus: "Approved" | "Rejected"
) => {
  const store = getCRMStore();
  const corr = store.corrections.find((c) => c.id === correctionId);
  if (corr) {
    corr.status = newStatus;
    corr._updatedTimestamp = Date.now();
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const updateLeaveStatusInStore = (
  leaveId: string,
  newStatus: "APPROVED" | "REJECTED"
) => {
  const store = getCRMStore();
  const leave = store.leaves.find((l) => l.id === leaveId);
  if (leave) {
    leave.status = newStatus;
    leave._updatedTimestamp = Date.now();
    if (newStatus === "APPROVED") {
      leave.balanceRemaining = Math.max(0, leave.balanceRemaining - leave.days);
    }
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const applyLeaveInStore = (data: {
  employeeName: string;
  employeeCode: string;
  department: string;
  leaveType: LeaveRequest["leaveType"];
  startDate: string;
  endDate: string;
  period: LeaveRequest["period"];
  days: number;
  reason: string;
}) => {
  const store = getCRMStore();
  const emp = store.employees.find((e) => e.code === data.employeeCode);
  const total = emp ? emp.casualLeaves + emp.sickLeaves : 12;

  const newLeave: LeaveRequest = {
    id: `lv-${Date.now()}`,
    employeeName: data.employeeName,
    employeeCode: data.employeeCode,
    department: data.department,
    leaveType: data.leaveType,
    startDate: data.startDate,
    endDate: data.endDate,
    period: data.period,
    days: data.days,
    reason: data.reason,
    status: "PENDING",
    appliedAt: "Just now",
    balanceRemaining: Math.max(0, total - data.days),
    totalEntitlement: total,
    _updatedTimestamp: Date.now(),
  };

  store.leaves = [newLeave, ...store.leaves];
  saveCRMStore(store);
  return newLeave;
};

export const cancelLeaveInStore = (leaveId: string, employeeCode: string): boolean => {
  const store = getCRMStore();
  const normCode = (employeeCode || "").trim().toUpperCase();
  const idx = (store.leaves || []).findIndex((l) => l.id === leaveId);
  if (idx === -1) return false;
  const lv = store.leaves[idx];
  if (lv.status !== "PENDING") return false;
  if (normCode && (lv.employeeCode || "").trim().toUpperCase() !== normCode) return false;
  store.leaves[idx] = { ...lv, status: "CANCELLED" as LeaveRequest["status"], _updatedTimestamp: Date.now() };
  saveCRMStore(store);
  return true;
};

export const isTaskAssignedToEmployee = (
  task: TaskItem,
  empCode?: string,
  empName?: string
): boolean => {
  if (!task) return false;
  const cleanCode = (empCode || "").trim().toUpperCase();
  const cleanName = (empName || "").trim().toLowerCase();
  const taskCode = (task.assigneeCode || "").trim().toUpperCase();
  const taskName = (task.assignee || "").trim().toLowerCase();
  if (taskName === "all" || taskName === "all employees" || taskCode === "ALL") {
    return true;
  }
  if (taskCode) {
    return Boolean(cleanCode && taskCode === cleanCode);
  }
  return Boolean(cleanName && taskName && taskName === cleanName);
};

export const isOrderAssignedToEmployee = (
  order: OrderItem,
  empCode?: string,
  empName?: string
): boolean => {
  if (!order) return false;
  const cleanCode = (empCode || "").trim().toUpperCase();
  const cleanName = (empName || "").trim().toLowerCase();
  const orderCode = (order.assignedToCode || "").trim().toUpperCase();
  if (orderCode && cleanCode) {
    if (orderCode === cleanCode) return true;
  }
  if (cleanCode && (order.claimedBy || "").trim().toUpperCase() === cleanCode) return true;
  if (cleanName) {
    if ((order.claimedBy || "").trim().toLowerCase() === cleanName) return true;
    if ((order.packedBy || "").trim().toLowerCase() === cleanName) return true;
    if ((order.assignedToName || "").trim().toLowerCase() === cleanName) return true;
    if ((order.assignedDriverCode || "").trim().toUpperCase() === cleanCode && cleanCode) return true;
  }
  return false;
};

export const isValidShopQrToken = (token: string): boolean => {
  const raw = (token || "").trim();
  if (!raw) return false;
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const parsed = JSON.parse(raw) as { type?: string; nonce?: string; token?: string };
      if (parsed.type === "WCRM_ATTENDANCE_SHOP_QR" && typeof parsed.nonce === "string") {
        return /^WCRM-SHOP-[A-Z0-9]{4,}-[A-Z0-9]{4,}$/i.test(parsed.nonce.trim());
      }
      return false;
    } catch {
      return false;
    }
  }
  return /^WCRM-SHOP-[A-Z0-9]{4,}-[A-Z0-9]{4,}$/i.test(raw);
};

export const updateEmployeePasswordInStore = (employeeCode: string, newPassword: string): boolean => {
  const store = getCRMStore();
  const norm = (employeeCode || "").trim().toUpperCase();
  const emp = (store.employees || []).find((e) => (e.code || "").trim().toUpperCase() === norm);
  if (!emp) return false;
  emp.initialPassword = newPassword;
  saveCRMStore(store);
  return true;
};

export const createAdvanceRequestInStore = (data: {
  employeeId: string;
  employee: string;
  code: string;
  department: string;
  amount: number;
  reason: string;
  mode: AdvanceRequest["mode"];
}) => {
  const store = getCRMStore();
  const newAdv: AdvanceRequest = {
    id: `adv-${Date.now()}`,
    employeeId: data.employeeId,
    employee: data.employee,
    code: data.code,
    department: data.department,
    amount: data.amount,
    outstanding: data.amount,
    reason: data.reason,
    mode: data.mode,
    status: "Pending Approval",
    requestedAt: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
    _updatedTimestamp: Date.now(),
  };

  store.advances = [newAdv, ...store.advances];
  saveCRMStore(store);
  return newAdv;
};

export const addComplaintInStore = (data: {
  category: ComplaintItem["category"];
  subject: string;
  description: string;
  raisedBy: string;
  employeeCode: string;
  department: string;
  visibility: ComplaintItem["visibility"];
  priority: ComplaintItem["priority"];
}) => {
  const store = getCRMStore();
  const newComp: ComplaintItem = {
    id: `comp-${Date.now()}`,
    category: data.category,
    subject: data.subject,
    description: data.description,
    raisedBy: data.raisedBy,
    employeeCode: data.employeeCode,
    department: data.department,
    visibility: data.visibility,
    priority: data.priority,
    status: "OPEN",
    _updatedTimestamp: Date.now(),
    createdAt: new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
    comments: [
      {
        author: data.raisedBy,
        role: "EMPLOYEE",
        text: data.description,
        time: new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    ],
  };

  store.complaints = [newComp, ...store.complaints];
  saveCRMStore(store);
  return newComp;
};

export const createComplaintInStore = addComplaintInStore;

export const addComplaintCommentInStore = (
  complaintId: string,
  authorOrComment: string | { author: string; role: "ADMIN" | "EMPLOYEE"; text: string; time: string },
  role?: "ADMIN" | "EMPLOYEE",
  text?: string,
  newStatus?: ComplaintItem["status"]
) => {
  const store = getCRMStore();
  const complaint = store.complaints.find((c) => c.id === complaintId);
  if (complaint) {
    if (!complaint.comments) complaint.comments = [];
    if (typeof authorOrComment === "object") {
      complaint.comments.push(authorOrComment);
    } else {
      complaint.comments.push({
        author: authorOrComment,
        role: role || "ADMIN",
        text: text || "",
        time: new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      });
      if (newStatus) complaint.status = newStatus;
    }
    complaint._updatedTimestamp = Date.now();
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const applyAdvanceInStore = (data: {
  employee?: string;
  employeeCode?: string;
  code?: string;
  department?: string;
  amount: number;
  reason: string;
  mode?: AdvanceRequest["mode"];
  repaymentTerm?: AdvanceRequest["mode"];
  repaymentMonths?: number;
}) => {
  return createAdvanceRequestInStore({
    employeeId: "2",
    employee: data.employee || "Bharat vyas",
    code: data.code || data.employeeCode || "E001",
    department: data.department || "Operations",
    amount: data.amount,
    reason: data.reason,
    mode: data.mode || data.repaymentTerm || "SALARY_DEDUCTION",
  });
};

export const updateShopSettingsInStore = (settings: Partial<ShopSettings>) => {
  const store = getCRMStore();
  store.settings = {
    ...store.settings,
    ...settings,
    lastUpdated: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
  };
  saveCRMStore(store);
  return store.settings;
};

export const isLedgerCreditType = (type: LedgerEntry["type"] | string): boolean => {
  return (
    type === "SALARY_CREDIT" ||
    type === "BONUS_INCENTIVE" ||
    type === "EXPENSE_REIMBURSEMENT" ||
    type === "ADVANCE_REPAYMENT" ||
    type === "OPENING_SALARY_PAYABLE"
  );
};

export const parseLedgerDateToMs = (rawDate?: string): number => {
  if (!rawDate) return 0;
  const clean = rawDate.replace(/\s+at\s+/i, " ").trim();
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]), 0, 0, 0, 0).getTime();
  }
  const parsed = Date.parse(clean);
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const getLedgerEntrySortMs = (entry: LedgerEntry): number => {
  if (typeof entry.timestampMs === "number" && entry.timestampMs > 0) {
    return entry.timestampMs;
  }
  const dateMs = parseLedgerDateToMs(entry.date);
  if (dateMs > 0) return dateMs;
  const idMatch = String(entry.id || "").match(/(\d{10,13})/);
  return idMatch ? Number(idMatch[1]) : 0;
};

const getLedgerIdSequenceMs = (id?: string): number => {
  const m = String(id || "").match(/(\d{10,13})/);
  return m ? Number(m[1]) : 0;
};

export const recalculateEmployeeLedgerBalances = (store: CRMStoreData, empCode: string): number => {
  const norm = (empCode || "").trim().toUpperCase();
  if (!norm || !Array.isArray(store.ledger)) return 0;

  const empEntries = store.ledger.filter(
    (l) => (l.employeeCode || "").trim().toUpperCase() === norm
  );

  // Sort chronologically ascending (Opening Balance entries tie-break before same-timestamp transactions)
  empEntries.sort((a, b) => {
    const tA = getLedgerEntrySortMs(a);
    const tB = getLedgerEntrySortMs(b);
    if (tA !== tB) return tA - tB;
    const isOpenA = String(a.type || "").startsWith("OPENING_") ? 0 : 1;
    const isOpenB = String(b.type || "").startsWith("OPENING_") ? 0 : 1;
    if (isOpenA !== isOpenB) return isOpenA - isOpenB;
    return getLedgerIdSequenceMs(a.id) - getLedgerIdSequenceMs(b.id);
  });

  let running = 0;
  empEntries.forEach((item) => {
    const amt = Number(item.amount) || 0;
    running = isLedgerCreditType(item.type) ? running + amt : running - amt;
    item.runningBalance = running;
  });

  // Sort store.ledger newest-first globally so UI views & index [0] stay current
  store.ledger.sort((a, b) => {
    const diff = getLedgerEntrySortMs(b) - getLedgerEntrySortMs(a);
    if (diff !== 0) return diff;
    return getLedgerIdSequenceMs(b.id) - getLedgerIdSequenceMs(a.id);
  });

  return running;
};

const applyAdvanceRepaymentFIFO = (
  store: CRMStoreData,
  empCode: string,
  repaymentAmount: number
): string[] => {
  const norm = (empCode || "").trim().toUpperCase();
  let remaining = Number(repaymentAmount) || 0;
  const settledIds: string[] = [];
  if (!norm || remaining <= 0 || !Array.isArray(store.advances)) return settledIds;

  // Sort employee Disbursed advances oldest-first (FIFO)
  const openAdvs = store.advances
    .filter(
      (a) =>
        ((a.code || a.employeeId || "").trim().toUpperCase() === norm) &&
        a.status === "Disbursed" &&
        (Number(a.outstanding) || 0) > 0
    )
    .sort((a, b) => {
      const tA = Number(a._updatedTimestamp) || parseLedgerDateToMs(a.disbursedAt || a.requestedAt);
      const tB = Number(b._updatedTimestamp) || parseLedgerDateToMs(b.disbursedAt || b.requestedAt);
      return tA - tB;
    });

  for (const adv of openAdvs) {
    if (remaining <= 0) break;
    const curOut = Number(adv.outstanding) || 0;
    const deducted = Math.min(curOut, remaining);
    adv.outstanding = Math.max(0, curOut - deducted);
    adv._updatedTimestamp = Date.now();
    remaining -= deducted;
    settledIds.push(adv.id);
  }
  return settledIds;
};

export const computeEmployeeUnifiedAdvanceDue = (store: CRMStoreData, empCode: string): number => {
  const norm = (empCode || "").trim().toUpperCase();
  if (!norm) return 0;

  const empLedger = (store.ledger || []).filter(
    (l) => (l.employeeCode || "").trim().toUpperCase() === norm
  );

  const ledgerDebits = empLedger
    .filter((l) => l.type === "OPENING_ADVANCE_BALANCE" || l.type === "ADVANCE_DISBURSEMENT")
    .reduce((sum, l) => sum + (Number(l.amount) || 0), 0);

  const ledgerRepayments = empLedger
    .filter((l) => l.type === "ADVANCE_REPAYMENT")
    .reduce((sum, l) => sum + (Number(l.amount) || 0), 0);

  const linkedAdvIds = new Set<string>();
  let disbursementRowsCount = 0;
  empLedger.forEach((l) => {
    if (l.type === "ADVANCE_DISBURSEMENT") {
      disbursementRowsCount += 1;
      (l.settledAdvanceIds || []).forEach((id) => linkedAdvIds.add(id));
    }
  });

  const empDisbursedAdvs = (store.advances || []).filter(
    (a) =>
      ((a.code || a.employeeId || "").trim().toUpperCase() === norm) &&
      a.status === "Disbursed"
  );

  // Account safely for any legacy Disbursed advance rows without a matching ledger entry
  let unlinkedLegacyOutstanding = 0;
  if (empDisbursedAdvs.length > disbursementRowsCount) {
    const unlinked = empDisbursedAdvs.filter((a) => !linkedAdvIds.has(a.id));
    const missingCount = empDisbursedAdvs.length - disbursementRowsCount;
    unlinked.slice(0, missingCount).forEach((a) => {
      unlinkedLegacyOutstanding += Number(a.outstanding ?? a.amount) || 0;
    });
  }

  return Math.max(0, ledgerDebits + unlinkedLegacyOutstanding - ledgerRepayments);
};

export const addLedgerEntryInStore = (entry: Omit<LedgerEntry, "id" | "runningBalance">) => {
  const store = getCRMStore();
  if (!Array.isArray(store.ledger)) store.ledger = [];

  const resolvedTs =
    typeof entry.timestampMs === "number" && entry.timestampMs > 0
      ? entry.timestampMs
      : parseLedgerDateToMs(entry.date) || Date.now();

  let settledAdvanceIds = entry.settledAdvanceIds;
  if (entry.type === "ADVANCE_REPAYMENT" && (!settledAdvanceIds || settledAdvanceIds.length === 0)) {
    settledAdvanceIds = applyAdvanceRepaymentFIFO(store, entry.employeeCode, entry.amount);
  }

  const newEntry: LedgerEntry = {
    id: `led-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    ...entry,
    amount: Number(entry.amount) || 0,
    timestampMs: resolvedTs,
    settledAdvanceIds,
    runningBalance: 0,
  };
  store.ledger = [newEntry, ...store.ledger];
  recalculateEmployeeLedgerBalances(store, newEntry.employeeCode);
  saveCRMStore(store);
  return newEntry;
};

// ORDER ACTIONS
export const getOrderDateString = (order: OrderItem): string => {
  if (!order) return "";
  const createdStr = order.created || order.updatedAt || "";
  if (!createdStr) return "";
  const clean = createdStr.replace(/\s+at\s+/i, " ").trim();
  const parsed = Date.parse(clean);
  if (!isNaN(parsed) && parsed > 0) {
    const d = new Date(parsed);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  return "";
};

export const getOrderTimestamp = (order: OrderItem): number => {
  if (!order) return 0;
  if (typeof (order as any)._updatedTimestamp === "number" && (order as any)._updatedTimestamp > 0) {
    return (order as any)._updatedTimestamp;
  }
  if (typeof (order as any)._createdTimestamp === "number" && (order as any)._createdTimestamp > 0) {
    return (order as any)._createdTimestamp;
  }
  if ((order as any).updatedAt) {
    const t = Date.parse((order as any).updatedAt);
    if (!isNaN(t) && t > 0) return t;
  }
  const idMatch = String(order.id || "").match(/\d{12,14}/);
  if (idMatch) {
    const t = parseInt(idMatch[0], 10);
    if (!isNaN(t) && t > 1000000000000) return t;
  }
  if (order.created) {
    const direct = Date.parse(order.created);
    if (!isNaN(direct) && direct > 0) return direct;
    const dmy = String(order.created).match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (dmy) {
      const t = new Date(parseInt(dmy[3], 10), parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10)).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
  }
  const codeNum = parseInt(String(order.orderCode || "").replace(/\D/g, "") || "0", 10);
  if (codeNum > 0) return codeNum;
  return 0;
};

export const sortOrdersNewestFirst = (list: OrderItem[]): OrderItem[] => {
  return [...list].sort((a, b) => {
    const timeA = getOrderTimestamp(a);
    const timeB = getOrderTimestamp(b);
    if (timeB !== timeA) {
      return timeB - timeA;
    }
    const codeA = parseInt(String(a.orderCode || "").replace(/\D/g, "") || "0", 10);
    const codeB = parseInt(String(b.orderCode || "").replace(/\D/g, "") || "0", 10);
    return codeB - codeA;
  });
};

export const registerOrderInStore = (data: {
  orderCode?: string;
  customerName: string;
  phone: string;
  address?: string;
  itemsCount: number;
  itemsDescription?: string;
  priority?: "Normal" | "High" | "Urgent";
  receiptPhoto?: string;
  receiptPhotos?: string[];
  notes?: string;
  status?: OrderItem["status"];
  broadcastTarget?: "ALL" | "SPECIFIC";
  assignedToCode?: string;
  assignedToName?: string;
  createdByName?: string;
  createdByRole?: "ADMIN" | "EMPLOYEE";
}) => {
  const store = getCRMStore();
  const isDirectSpecific = data.broadcastTarget === "SPECIFIC" && Boolean(data.assignedToName);
  const nowTs = Date.now();
  const nowIso = new Date().toISOString();

  const newOrder: OrderItem = {
    id: `ord-${nowTs}`,
    orderCode: data.orderCode || `ORD-${String(store.orders.length + 1).padStart(4, "0")}`,
    customerName: data.customerName,
    phone: data.phone,
    address: data.address,
    itemsCount: data.itemsCount || 1,
    itemsDescription: data.itemsDescription,
    priority: data.priority || "Normal",
    receiptPhoto: (data.receiptPhotos && data.receiptPhotos.length > 0) ? data.receiptPhotos[0] : data.receiptPhoto,
    receiptPhotos: (data.receiptPhotos && data.receiptPhotos.length > 0) ? data.receiptPhotos : (data.receiptPhoto ? [data.receiptPhoto] : []),
    notes: data.notes,
    status: isDirectSpecific ? "Claimed" : (data.status || "Broadcasted"),
    claimedBy: isDirectSpecific ? data.assignedToName : undefined,
    claimedAt: isDirectSpecific
      ? new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : undefined,
    broadcastTarget: data.broadcastTarget || (isDirectSpecific ? "SPECIFIC" : "ALL"),
    assignedToCode: data.assignedToCode,
    assignedToName: data.assignedToName,
    createdByName: data.createdByName || "System Admin",
    createdByRole: data.createdByRole || "ADMIN",
    created: new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
    _createdTimestamp: nowTs,
    _updatedTimestamp: nowTs,
    updatedAt: nowIso,
    _localPendingSync: true,
  };

  store.orders = [newOrder, ...(store.orders || []).filter((o) => o.id !== newOrder.id)];
  saveCRMStore(store);
  return newOrder;
};

// ROLE & PERMISSION HELPERS
export const saveRolesInStore = (roles: RoleItem[]) => {
  const store = getCRMStore();
  store.roles = roles;
  saveCRMStore(store);
  return store.roles;
};

export const canEmployeeBroadcastOrders = (employeeCode?: string): boolean => {
  const store = getCRMStore();
  if (!store.roles || store.roles.length === 0) return true;
  const empRole = store.roles.find((r) => r.name === "EMPLOYEE");
  if (!empRole) return true;
  return empRole.permissions.includes("orders.broadcast") || empRole.permissions.includes("*");
};

export const claimOrderInStore = (orderId: string, employeeName: string) => {
  const store = getCRMStore();
  const order = store.orders.find((o) => o.id === orderId);
  if (order) {
    order.status = "Claimed";
    order.claimedBy = employeeName;
    order.packedBy = employeeName;
    order._updatedTimestamp = Date.now();
    order.updatedAt = new Date().toISOString();
    order.claimedAt = new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    // Move updated order to top of list
    store.orders = [order, ...(store.orders || []).filter((o) => o.id !== orderId)];
    _touchShiftActivityOnStore(store, order.assignedToCode || employeeName, `Claimed Order ${order.orderCode}`);
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const updateOrderStatusInStore = (orderId: string, status: OrderItem["status"]) => {
  const store = getCRMStore();
  const order = store.orders.find((o) => o.id === orderId);
  if (order) {
    order.status = status;
    order._updatedTimestamp = Date.now();
    order.updatedAt = new Date().toISOString();
    if (status === "Delivered") {
      order.deliveredAt = new Date().toLocaleDateString("en-US", {
        month: "short",
        day: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    // Move updated order to top of list
    store.orders = [order, ...(store.orders || []).filter((o) => o.id !== orderId)];
    const actor = order.assignedToCode || order.claimedBy || order.packedBy || "";
    if (actor) {
      _touchShiftActivityOnStore(store, actor, `Order ${order.orderCode} -> ${status}`);
    }
    saveCRMStore(store);
    return true;
  }
  return false;
};


export const dispatchOrderInStore = (
  orderId: string,
  data: {
    deliveryMode: "DRIVER" | "CUSTOMER_PICKUP";
    driverName?: string;
    driverCode?: string;
    driverPhone?: string;
    vehicleNumber?: string;
    notes?: string;
  }
): boolean => {
  const store = getCRMStore();
  const order = (store.orders || []).find((o) => o.id === orderId);
  if (!order) return false;

  const nowFormatted = new Date().toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  order.deliveryMode = data.deliveryMode;
  if (data.notes) order.deliveryNotes = data.notes;
  order._updatedTimestamp = Date.now();
  order.updatedAt = new Date().toISOString();

  if (data.deliveryMode === "CUSTOMER_PICKUP") {
    order.status = "Delivered";
    order.deliveredAt = nowFormatted;
    order.handoverToCustomerAt = nowFormatted;
  } else {
    order.status = "In Transit";
    order.assignedDriverName = data.driverName || "Assigned Driver";
    order.assignedDriverCode = data.driverCode || "";
    order.assignedDriverPhone = data.driverPhone || "";
    order.assignedVehicleNumber = data.vehicleNumber || "";
    order.inTransitAt = nowFormatted;
  }

  store.orders = [order, ...(store.orders || []).filter((o) => o.id !== orderId)];
  const dispatchActor = data.driverCode || order.assignedToCode || order.claimedBy || order.packedBy || "";
  if (dispatchActor) {
    _touchShiftActivityOnStore(store, dispatchActor, `Dispatched Order ${order.orderCode} (${data.deliveryMode})`);
  }
  saveCRMStore(store);
  return true;
};

export const completeOrderDeliveryInStore = (
  orderId: string,
  data?: { notes?: string; podPhoto?: string; podSignature?: string }
): boolean => {
  const store = getCRMStore();
  const order = (store.orders || []).find((o) => o.id === orderId);
  if (!order) return false;

  const nowFormatted = new Date().toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  order.status = "Delivered";
  order.deliveredAt = nowFormatted;
  if (data?.notes) {
    order.deliveryNotes = data.notes;
  }
  if (data?.podPhoto) {
    order.podPhoto = data.podPhoto;
  }
  if (data?.podSignature) {
    order.podSignature = data.podSignature;
  }
  order._updatedTimestamp = Date.now();
  order.updatedAt = new Date().toISOString();

  store.orders = [order, ...(store.orders || []).filter((o) => o.id !== orderId)];
  const delivActor = order.assignedDriverCode || order.assignedToCode || order.claimedBy || order.packedBy || "";
  if (delivActor) {
    _touchShiftActivityOnStore(store, delivActor, `Delivered Order ${order.orderCode}`);
  }
  saveCRMStore(store);
  return true;
};

export const editOrderInStore = (orderId: string, updates: Partial<OrderItem>): boolean => {
  const store = getCRMStore();
  const index = (store.orders || []).findIndex((o) => o.id === orderId);
  if (index === -1) return false;
  const existing = store.orders[index];

  // Prevent edit if already in transit / ready / delivered
  if (existing.status === "Ready" || existing.status === "Delivered") {
    return false;
  }

  const nowTs = Date.now();
  const nowIso = new Date().toISOString();

  let finalPhotos = updates.receiptPhotos;
  if (!finalPhotos || finalPhotos.length === 0) {
    if (updates.receiptPhoto) {
      finalPhotos = [updates.receiptPhoto];
    } else if (existing.receiptPhotos && existing.receiptPhotos.length > 0) {
      finalPhotos = existing.receiptPhotos;
    } else if (existing.receiptPhoto) {
      finalPhotos = [existing.receiptPhoto];
    } else {
      finalPhotos = [];
    }
  }

  const finalSinglePhoto = finalPhotos[0] || updates.receiptPhoto || existing.receiptPhoto;

  const updatedOrder: OrderItem = {
    ...existing,
    ...updates,
    receiptPhoto: finalSinglePhoto,
    receiptPhotos: finalPhotos,
    _updatedTimestamp: nowTs,
    updatedAt: nowIso,
  };

  store.orders[index] = updatedOrder;
  saveCRMStore(store);
  return true;
};

export const deleteOrderInStore = (orderId: string) => {
  addDeletedOrderId(orderId);
  const store = getCRMStore();
  store.orders = (store.orders || []).filter((o) => o.id !== orderId);
  if (!store.deletedOrderIds) store.deletedOrderIds = [];
  if (!store.deletedOrderIds.includes(orderId)) {
    store.deletedOrderIds.push(orderId);
  }
  const allDeleted = Array.from(getDeletedOrderIds());
  saveCRMStore(store, { deletedOrderIds: allDeleted });
  return true;
};

// TASK ACTIONS
export const createTaskInStore = (data: {
  title: string;
  description?: string;
  priority?: "Normal" | "High" | "Urgent";
  due: string;
  assignee: string;
  assigneeCode?: string;
}) => {
  const store = getCRMStore();
  const newTask: TaskItem = {
    id: `tsk-${Date.now()}`,
    title: data.title,
    description: data.description,
    priority: data.priority || "Normal",
    status: "In Progress",
    due: data.due,
    assignee: data.assignee,
    assigneeCode: data.assigneeCode || "E001",
    created: new Date().toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
  };

  store.tasks = [newTask, ...store.tasks];
  saveCRMStore(store);
  return newTask;
};

export const submitTaskEvidenceInStore = (
  taskId: string,
  evidenceNote: string,
  evidenceFiles?: string | string[]
) => {
  const store = getCRMStore();
  const task = store.tasks.find((t) => t.id === taskId);
  if (task) {
    const filesArray = (
      Array.isArray(evidenceFiles)
        ? evidenceFiles
        : evidenceFiles
        ? [evidenceFiles]
        : []
    )
      .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      .slice(0, 5);
    task.status = "Submitted";
    task.revisionRequested = false;
    task.evidenceNote = evidenceNote;
    task.evidenceFiles = filesArray.length > 0 ? filesArray : undefined;
    task.evidenceFile = filesArray[0];
    task._updatedTimestamp = Date.now();
    _touchShiftActivityOnStore(store, task.assigneeCode || task.assignee || "", `Submitted Task: ${task.title}`);
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const reviewTaskInStore = (
  taskId: string,
  action: "APPROVE" | "REJECT" | "Approved" | "Rejected",
  rejectReason?: string
) => {
  const store = getCRMStore();
  const task = store.tasks.find((t) => t.id === taskId);
  if (task) {
    if (action === "APPROVE" || action === "Approved") {
      task.status = "Completed";
      task.revisionRequested = false;
    } else {
      task.status = "In Progress";
      task.revisionRequested = true;
      const reasonText = (rejectReason || "").trim();
      task.evidenceNote = reasonText
        ? `[REJECTED: ${reasonText}] Previous note: ${task.evidenceNote || ""}`
        : `[REJECTED] Revision requested by Admin. Previous note: ${task.evidenceNote || ""}`;
    }
    task._updatedTimestamp = Date.now();
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const updateTaskStatusInStore = (taskId: string, status: TaskItem["status"]) => {
  const store = getCRMStore();
  const task = store.tasks.find((t) => t.id === taskId);
  if (task) {
    task.status = status;
    task._updatedTimestamp = Date.now();
    _touchShiftActivityOnStore(store, task.assigneeCode || task.assignee || "", `Task ${task.title} -> ${status}`);
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const deleteTaskInStore = (taskId: string) => {
  const store = getCRMStore();
  store.tasks = store.tasks.filter((t) => t.id !== taskId);
  saveCRMStore(store, { deletedTaskIds: [taskId] });
  return true;
};

// SHIFT / ATTENDANCE ACTIONS
export const checkInEmployeeInStore = (data: {
  employeeCode: string;
  employeeName: string;
  department?: string;
  distanceM?: number;
  verifiedViaQR?: boolean;
  latitude?: number;
  longitude?: number;
  accuracyM?: number;
}) => {
  const store = getCRMStore();
  const allowedRadius = store.settings?.geofenceRadiusM || 10;
  if (!data.verifiedViaQR && typeof data.distanceM === "number" && data.distanceM > allowedRadius) {
    throw new Error(`Location outside geofence: ${data.distanceM}m exceeds allowed shop limit of ${allowedRadius}m.`);
  }
  const now = new Date();
  const today = now.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const nowTime = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  const activeShift: ActiveShiftState = {
    employeeCode: data.employeeCode,
    employeeName: data.employeeName,
    department: data.department || "Operations",
    shiftState: "ACTIVE",
    checkInTime: nowTime,
    checkInTimestamp: Date.now(),
    totalBreakSeconds: 0,
    date: today,
    distanceM: data.distanceM ?? (data.verifiedViaQR ? 0 : 20),
    verifiedViaQR: Boolean(data.verifiedViaQR),
    latitude: data.latitude,
    longitude: data.longitude,
    accuracyM: data.accuracyM,
    lastActivityTimestamp: Date.now(),
    lastActivityDescription: "Shift Check-In",
    _updatedTimestamp: Date.now(),
  };

  if (!store.activeShifts) store.activeShifts = {};
  const upperCode = (data.employeeCode || "").trim().toUpperCase();
  store.activeShifts[data.employeeCode] = activeShift;
  if (upperCode) store.activeShifts[upperCode] = activeShift;

  // Sync to attendance record with case-insensitive matching
  const existingIndex = store.attendance.findIndex(
    (a) =>
      ((a.employeeCode || "").trim().toLowerCase() === (data.employeeCode || "").trim().toLowerCase() ||
       (a.employeeName || "").trim().toLowerCase() === (data.employeeName || "").trim().toLowerCase()) &&
      (a.date === today || (a.date && a.date.includes(today.split(",")[0])))
  );

  const attRecord: AttendanceRecord = {
    id: `att-${Date.now()}`,
    employeeName: data.employeeName,
    employeeCode: data.employeeCode,
    department: data.department || "Operations",
    date: today,
    checkIn: nowTime,
    checkOut: "—",
    workedHours: 0,
    overtimeHours: 0,
    classification: "PARTIAL_DAY",
    status: "Present",
    distanceM: data.distanceM ?? 20,
  };

  if (existingIndex >= 0) {
    store.attendance[existingIndex] = {
      ...store.attendance[existingIndex],
      status: "Present",
      checkIn: nowTime,
      checkOut: "—",
      distanceM: data.distanceM ?? 20,
    };
  } else {
    store.attendance = [attRecord, ...store.attendance];
  }

  saveCRMStore(store);
  return activeShift;
};

export const rollbackRejectedShiftInStore = (employeeCode: string) => {
  if (typeof window === "undefined") return;
  const store = getCRMStore();
  const cleanCode = (employeeCode || "").trim().toUpperCase();
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  if (store.activeShifts) {
    for (const k of Object.keys(store.activeShifts)) {
      const sh = store.activeShifts[k];
      if (
        k.trim().toUpperCase() === cleanCode ||
        (sh && (sh.employeeCode || "").trim().toUpperCase() === cleanCode)
      ) {
        delete store.activeShifts[k];
      }
    }
  }
  store.attendance = (store.attendance || []).filter(
    (a) =>
      !(
        (a.employeeCode || "").trim().toUpperCase() === cleanCode &&
        (a.date === today || (a.date && a.date.includes(today.split(",")[0]))) &&
        (!a.checkOut || a.checkOut === "—")
      )
  );
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    window.dispatchEvent(new Event("wcrm_store_updated"));
  } catch {}
};

/**
 * Dynamically computes worked hours for active or completed attendance records
 */
export const getDynamicWorkedHours = (
  record: AttendanceRecord,
  shift?: ActiveShiftState | null
): { hours: number; mins: number; display: string } => {
  // If completed and checkOut exists
  if (record.checkOut && record.checkOut !== "—" && record.workedHours > 0) {
    const mins = Math.round(record.workedHours * 60);
    return {
      hours: record.workedHours,
      mins,
      display: `${record.workedHours} hrs`,
    };
  }

  // If on duty (shift is active or record has unclosed checkIn)
  if (record.status === "Present" || (shift && (shift.shiftState === "ACTIVE" || shift.shiftState === "ON_BREAK"))) {
    let checkInTimestamp = shift?.checkInTimestamp;

    if (!checkInTimestamp && record.checkIn && record.checkIn !== "—") {
      try {
        const parts = record.checkIn.match(/(\d+):(\d+)(?:\s*(AM|PM))?/i);
        if (parts) {
          let h = parseInt(parts[1], 10);
          const m = parseInt(parts[2], 10);
          const ampm = parts[3]?.toUpperCase();
          if (ampm === "PM" && h < 12) h += 12;
          if (ampm === "AM" && h === 12) h = 0;
          const d = new Date();
          d.setHours(h, m, 0, 0);
          checkInTimestamp = d.getTime();
        }
      } catch {}
    }

    if (checkInTimestamp) {
      const store = getCRMStore();
      const allowedBreakSec = ((store.settings?.allowedBreakMinutes != null ? store.settings.allowedBreakMinutes : 60)) * 60;
      const ongoingBreak = shift?.breakStartedAt ? Math.floor((Date.now() - shift.breakStartedAt) / 1000) : 0;
      const totalBreakSec = (shift?.totalBreakSeconds || 0) + ongoingBreak;
      const excessBreakSec = Math.max(0, totalBreakSec - allowedBreakSec);

      const grossElapsedSec = Math.max(0, Math.floor((Date.now() - checkInTimestamp) / 1000));
      const netWorkedSec = Math.max(0, grossElapsedSec - excessBreakSec);
      const hours = Math.floor(netWorkedSec / 3600);
      const mins = Math.floor((netWorkedSec % 3600) / 60);
      const totalMins = Math.floor(netWorkedSec / 60);
      const decimal = Number((netWorkedSec / 3600).toFixed(1));
      const activeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

      return {
        hours: decimal,
        mins: totalMins,
        display: `${decimal} hrs (${activeStr} active)`,
      };
    }
  }

  return {
    hours: record.workedHours || 0,
    mins: Math.round((record.workedHours || 0) * 60),
    display: record.workedHours > 0 ? `${record.workedHours} hrs` : "0 hrs",
  };
};

const formatLocalISODate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

export function isShiftForToday(shift: any): boolean {
  if (!shift || typeof shift !== "object") return false;
  const now = new Date();
  const todayDateStr = now.toDateString();
  const todayLocale = now.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const todayLocalISO = formatLocalISODate(now);
  const todayUTCISO = now.toISOString().split("T")[0];

  const isCompleted = String(shift.shiftState || "").trim().toUpperCase() === "COMPLETED";
  const ts = Number(shift.checkInTimestamp || 0);
  if (ts > 0) {
    const isSameDate = new Date(ts).toDateString() === todayDateStr;
    if (isSameDate) return true;
    // A COMPLETED shift from a previous calendar day must never block today's Check-In even if < 24h elapsed
    if (isCompleted) return false;
    const isWithin24h = Math.abs(Date.now() - ts) < 24 * 3600 * 1000;
    return isWithin24h;
  }
  const dateStr = String(shift.date || "").trim();
  if (!dateStr) return false;
  if (
    dateStr === todayLocale ||
    dateStr === todayLocalISO ||
    dateStr === todayUTCISO ||
    dateStr.includes(todayLocale)
  ) {
    return true;
  }
  return false;
}

export const findActiveShiftInStore = (
  store: CRMStoreData,
  employeeCode: string,
  employeeName?: string
): ActiveShiftState | null => {
  if (!store.activeShifts) store.activeShifts = {};

  const cleanCode = (employeeCode || "").trim().toLowerCase();
  const cleanName = (employeeName || "").trim().toLowerCase();

  // 1. Direct exact key match
  if (employeeCode && store.activeShifts[employeeCode]) {
    const s = store.activeShifts[employeeCode];
    if (isShiftForToday(s)) return s;
  }

  // 2. Case-insensitive key match
  for (const key of Object.keys(store.activeShifts)) {
    if (cleanCode && key.toLowerCase() === cleanCode) {
      const s = store.activeShifts[key];
      if (isShiftForToday(s)) return s;
    }
  }

  // 3. Match employeeCode or employeeName property inside shift object
  for (const s of Object.values(store.activeShifts)) {
    if (isShiftForToday(s)) {
      if (cleanCode && s.employeeCode && s.employeeCode.toLowerCase() === cleanCode) return s;
      if (cleanName && s.employeeName && s.employeeName.toLowerCase() === cleanName) return s;
    }
  }

  // 4. Match via store.employees
  const emp = (store.employees || []).find(
    (e) =>
      (cleanCode && (e.code.toLowerCase() === cleanCode || e.id.toLowerCase() === cleanCode)) ||
      (cleanName && e.name.toLowerCase() === cleanName)
  );
  if (emp) {
    if (store.activeShifts[emp.code] && isShiftForToday(store.activeShifts[emp.code])) {
      return store.activeShifts[emp.code];
    }
    if (store.activeShifts[emp.id] && isShiftForToday(store.activeShifts[emp.id])) {
      return store.activeShifts[emp.id];
    }
  }

  return null;
};

export interface EmployeeLiveStatus {
  isOnDuty: boolean;
  isOnBreak: boolean;
  shiftState: "NOT_STARTED" | "ACTIVE" | "ON_BREAK" | "COMPLETED";
  shift: ActiveShiftState | null;
  attendanceRecord: AttendanceRecord | null;
  checkInTime: string;
  checkOutTime: string;
  workedHours: number;
  workedDisplay: string;
  totalBreakSeconds: number;
  ongoingBreakSeconds: number;
  excessBreakMinutes: number;
  latitude?: number;
  longitude?: number;
  distanceM?: number;
  accuracyM?: number;
  lastLocationCapturedAt?: string;
  lastActivityDescription?: string;
  classification: "FULL_DAY" | "HALF_DAY" | "PARTIAL_DAY" | "ABSENT";
}

export const getEmployeeLiveStatus = (
  store: CRMStoreData,
  employeeCode: string,
  employeeName?: string
): EmployeeLiveStatus => {
  const shopLat = store.settings?.latitude || 26.893062;
  const shopLng = store.settings?.longitude || 74.76912;
  const allowedBreak = Number(store.settings?.allowedBreakMinutes) || 60;
  const requiredDailyHours = Number(store.settings?.requiredDailyHours) || 10;

  const cleanCode = (employeeCode || "").trim().toLowerCase();
  const cleanName = (employeeName || "").trim().toLowerCase();

  const rawShift = findActiveShiftInStore(store, employeeCode, employeeName);
  const isTodayShift = Boolean(rawShift && isShiftForToday(rawShift));
  const shift = isTodayShift ? rawShift : null;

  const todayNow = new Date();
  const todayStr = todayNow.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const todayISO = formatLocalISODate(todayNow);

  const matchingAtts = (store.attendance || []).filter((a) => {
    if (!a) return false;
    const aCode = (a.employeeCode || "").trim().toLowerCase();
    const aName = (a.employeeName || "").trim().toLowerCase();
    const matchesCodeOrName = (cleanCode && aCode === cleanCode) || (cleanName && aName === cleanName);
    if (!matchesCodeOrName) return false;

    const aDate = (a.date || "").trim();
    if (aDate === todayStr || aDate === todayISO || aDate.includes(todayStr.split(",")[0])) return true;
    const dt = new Date(aDate);
    if (!isNaN(dt.getTime()) && dt.toDateString() === new Date().toDateString()) return true;
    return false;
  });

  const existingAtt =
    matchingAtts.find((a) => a.status === "Present" || a.status === "On Break" || (a.checkIn && a.checkIn !== "—")) ||
    matchingAtts[0] ||
    null;

  const hasCompletedShift = Boolean(
    (shift && isTodayShift && shift.shiftState === "COMPLETED") ||
    (existingAtt && existingAtt.checkOut && existingAtt.checkOut !== "—" && existingAtt.checkOut.trim() !== "")
  );

  const isOnBreak = Boolean(
    !hasCompletedShift &&
      ((shift && isTodayShift && shift.shiftState === "ON_BREAK") ||
        (existingAtt && existingAtt.status === "On Break"))
  );

  const isOnDuty = Boolean(
    !hasCompletedShift &&
      ((shift && isTodayShift && (shift.shiftState === "ACTIVE" || shift.shiftState === "ON_BREAK")) ||
        (existingAtt && (existingAtt.status === "Present" || existingAtt.status === "On Break") && (!existingAtt.checkOut || existingAtt.checkOut === "—" || existingAtt.checkOut.trim() === "")))
  );

  const ongoingBreakSec = isOnBreak && shift?.breakStartedAt ? Math.floor((Date.now() - shift.breakStartedAt) / 1000) : 0;
  const totalBreakSec = (shift?.totalBreakSeconds || 0) + ongoingBreakSec;
  const excessBreakMins = Math.max(0, Math.round((totalBreakSec - allowedBreak * 60) / 60));

  const checkInTime = shift?.checkInTime || existingAtt?.checkIn || "—";
  const checkOutTime = shift?.checkOutTime || existingAtt?.checkOut || "—";

  let workedHours = 0;
  let workedDisplay = "0 hrs";

  if (isOnDuty || (existingAtt && existingAtt.status === "Present")) {
    const dynamic = getDynamicWorkedHours(
      existingAtt || {
        id: `att-live-${employeeCode}`,
        employeeName: employeeName || "Employee",
        employeeCode,
        department: "Operations",
        date: todayStr,
        checkIn: checkInTime,
        checkOut: checkOutTime,
        workedHours: 0,
        overtimeHours: 0,
        classification: "PARTIAL_DAY",
        status: isOnBreak ? ("On Break" as any) : "Present",
        distanceM: shift?.distanceM || 10,
      },
      shift
    );
    workedHours = dynamic.hours;
    workedDisplay = dynamic.display;
  } else if (existingAtt && existingAtt.workedHours > 0) {
    workedHours = existingAtt.workedHours;
    workedDisplay = `${workedHours} hrs`;
  }

  const classification = !isOnDuty && !existingAtt
    ? "ABSENT"
    : workedHours >= requiredDailyHours
    ? "FULL_DAY"
    : workedHours >= requiredDailyHours / 2
    ? "HALF_DAY"
    : "PARTIAL_DAY";

  const upperCode = (employeeCode || "").trim().toUpperCase();
  const locResp = store.locationResponses?.[upperCode] || store.locationResponses?.[employeeCode];
  const sessionLoc = store.activeSessions?.[upperCode]?.lastLocation || store.activeSessions?.[employeeCode]?.lastLocation;

  const shiftHasRealCoords = typeof shift?.latitude === "number" && typeof shift?.longitude === "number";
  const shiftLocTs = shift?.lastActivityTimestamp || shift?.checkInTimestamp || 0;
  const respTs = locResp?.respondedTimestamp || 0;

  let latitude: number | undefined;
  let longitude: number | undefined;
  let accuracyM: number | undefined = shift?.accuracyM;
  let lastLocationCapturedAt: string | undefined;

  if (locResp && typeof locResp.lat === "number" && typeof locResp.lng === "number" && (!shiftHasRealCoords || respTs >= shiftLocTs)) {
    latitude = locResp.lat;
    longitude = locResp.lng;
    if (locResp.accuracy != null) accuracyM = locResp.accuracy;
    lastLocationCapturedAt = locResp.capturedAt;
  } else if (shiftHasRealCoords) {
    latitude = shift!.latitude;
    longitude = shift!.longitude;
    lastLocationCapturedAt = shift?.checkInTime;
  } else if (sessionLoc && typeof sessionLoc.lat === "number" && typeof sessionLoc.lng === "number") {
    latitude = sessionLoc.lat;
    longitude = sessionLoc.lng;
    if (sessionLoc.accuracy != null) accuracyM = sessionLoc.accuracy;
    lastLocationCapturedAt = sessionLoc.capturedAt;
  }

  let distanceM: number | undefined =
    shift?.distanceM != null
      ? Math.round(shift.distanceM)
      : existingAtt?.distanceM != null
      ? Math.round(existingAtt.distanceM)
      : undefined;

  if (latitude != null && longitude != null && shopLat && shopLng) {
    const p1 = (latitude * Math.PI) / 180;
    const p2 = (shopLat * Math.PI) / 180;
    const dp = ((shopLat - latitude) * Math.PI) / 180;
    const dl = ((shopLng - longitude) * Math.PI) / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    distanceM = Math.round(6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a))));
  }

  return {
    isOnDuty,
    isOnBreak,
    shiftState: isOnBreak ? "ON_BREAK" : isOnDuty ? "ACTIVE" : shift?.shiftState || (existingAtt?.checkOut && existingAtt.checkOut !== "—" ? "COMPLETED" : "NOT_STARTED"),
    shift: isTodayShift ? shift : null,
    attendanceRecord: existingAtt,
    checkInTime,
    checkOutTime,
    workedHours,
    workedDisplay,
    totalBreakSeconds: totalBreakSec,
    ongoingBreakSeconds: ongoingBreakSec,
    excessBreakMinutes: excessBreakMins,
    latitude,
    longitude,
    distanceM,
    accuracyM,
    lastLocationCapturedAt,
    lastActivityDescription: shift?.lastActivityDescription || (isOnDuty ? "Active Duty" : undefined),
    classification,
  };
};

export const getActiveShift = (employeeCode: string, employeeName?: string): ActiveShiftState | null => {
  const store = getCRMStore();
  const rawShift = findActiveShiftInStore(store, employeeCode, employeeName);
  const isToday = rawShift && isShiftForToday(rawShift);
  if (isToday) {
    return rawShift;
  }
  // fallback – no shift for today
  return null;
};

export const startBreakInStore = (employeeCode: string, employeeName?: string) => {
  const store = getCRMStore();
  if (!store.activeShifts) store.activeShifts = {};
  let shift = findActiveShiftInStore(store, employeeCode, employeeName);
  if (!shift) {
    shift = getActiveShift(employeeCode, employeeName);
  }

  if (shift) {
    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    shift.shiftState = "ON_BREAK";
    shift.breakStartedAt = Date.now();
    shift.breakStartTime = nowTime;

    store.activeShifts[shift.employeeCode] = shift;
    if (employeeCode && employeeCode !== shift.employeeCode) {
      store.activeShifts[employeeCode] = shift;
    }

    saveCRMStore(store);
    return true;
  }
  return false;
};

export const endBreakInStore = (employeeCode: string, employeeName?: string) => {
  const store = getCRMStore();
  if (!store.activeShifts) store.activeShifts = {};
  let shift = findActiveShiftInStore(store, employeeCode, employeeName);
  if (!shift) {
    shift = getActiveShift(employeeCode, employeeName);
  }

  if (shift) {
    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (shift.breakStartedAt) {
      const elapsed = Math.max(0, Math.floor((Date.now() - shift.breakStartedAt) / 1000));
      shift.totalBreakSeconds = (shift.totalBreakSeconds || 0) + elapsed;
      shift.breakStartedAt = undefined;
    }
    shift.breakEndTime = nowTime;
    shift.shiftState = "ACTIVE";

    store.activeShifts[shift.employeeCode] = shift;
    if (employeeCode && employeeCode !== shift.employeeCode) {
      store.activeShifts[employeeCode] = shift;
    }

    saveCRMStore(store);
    return true;
  }
  return false;
};

export const checkOutEmployeeInStore = (employeeCode: string, employeeName?: string) => {
  const store = getCRMStore();
  if (!store.activeShifts) store.activeShifts = {};
  let shift = findActiveShiftInStore(store, employeeCode, employeeName);
  if (!shift) {
    shift = getActiveShift(employeeCode, employeeName);
  }

  if (shift) {
    const nowTime = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    shift.shiftState = "COMPLETED";
    shift.checkOutTime = nowTime;
    shift.checkOutTimestamp = Date.now();

    if (shift.breakStartedAt) {
      shift.totalBreakSeconds = (shift.totalBreakSeconds || 0) + Math.max(0, Math.floor((Date.now() - shift.breakStartedAt) / 1000));
      shift.breakStartedAt = undefined;
    }

    const allowedBreakSec = ((store.settings?.allowedBreakMinutes != null ? store.settings.allowedBreakMinutes : 60)) * 60;
    const totalBreakSec = shift.totalBreakSeconds || 0;
    const excessBreakSec = Math.max(0, totalBreakSec - allowedBreakSec);

    const grossElapsedSec = Math.max(0, Math.floor(((shift.checkOutTimestamp || Date.now()) - shift.checkInTimestamp) / 1000));
    const netWorkedSec = Math.max(0, grossElapsedSec - excessBreakSec);
    const totalHours = Number((netWorkedSec / 3600).toFixed(1));
    const requiredHours = Number(store.settings?.requiredDailyHours) || 12;
    const classification: AttendanceRecord["classification"] =
      totalHours >= requiredHours ? "FULL_DAY" : totalHours >= requiredHours / 2 ? "HALF_DAY" : "PARTIAL_DAY";
    const overtimeHours = 0; // Overtime strictly 0 per policy

    // Update in store.attendance
    const today = shift.date;
    const existingIndex = store.attendance.findIndex(
      (a) => (a.employeeCode === shift.employeeCode || a.employeeCode === employeeCode) && a.date === today
    );
    if (existingIndex >= 0) {
      store.attendance[existingIndex] = {
        ...store.attendance[existingIndex],
        checkOut: nowTime,
        workedHours: totalHours,
        overtimeHours: 0,
        classification,
        status: "Present",
      };
    }

    store.activeShifts[shift.employeeCode] = shift;
    if (employeeCode && employeeCode !== shift.employeeCode) {
      store.activeShifts[employeeCode] = shift;
    }

    saveCRMStore(store);
    return shift;
  }
  return null;
};

export const resetShiftForEmployeeInStore = (employeeCode: string) => {
  const store = getCRMStore();
  if (store.activeShifts && store.activeShifts[employeeCode]) {
    delete store.activeShifts[employeeCode];
    saveCRMStore(store);
    return true;
  }
  return false;
};

export const reopenEmployeeShiftInStore = (employeeCode: string, employeeName?: string): boolean => {
  const store = getCRMStore();
  if (!store.activeShifts) store.activeShifts = {};
  const upperCode = (employeeCode || "").trim().toUpperCase();
  const cleanName = (employeeName || "").trim().toLowerCase();
  const todayStr = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const nowTs = Date.now();

  let shift = findActiveShiftInStore(store, employeeCode, employeeName);
  const existingAttIdx = (store.attendance || []).findIndex(
    (a) =>
      ((a.employeeCode || "").trim().toUpperCase() === upperCode ||
        (cleanName && (a.employeeName || "").trim().toLowerCase() === cleanName)) &&
      (a.date === todayStr || (a.date && a.date.includes(todayStr.split(",")[0])))
  );
  const attRow = existingAttIdx >= 0 ? store.attendance[existingAttIdx] : null;

  if (!shift && attRow) {
    shift = {
      employeeCode: upperCode || attRow.employeeCode,
      employeeName: employeeName || attRow.employeeName || "Staff",
      department: attRow.department || "Operations",
      shiftState: "ACTIVE",
      checkInTime: attRow.checkIn && attRow.checkIn !== "—" ? attRow.checkIn : "09:00 AM",
      checkInTimestamp: nowTs - 60_000,
      totalBreakSeconds: 0,
      date: todayStr,
      distanceM: attRow.distanceM ?? 0,
    };
  }
  if (!shift) return false;

  shift.shiftState = "ACTIVE";
  delete shift.checkOutTime;
  delete shift.checkOutTimestamp;
  shift.reopenedTimestamp = nowTs;
  shift._updatedTimestamp = nowTs;
  shift.lastActivityTimestamp = nowTs;
  shift.lastActivityDescription = "Shift Reopened by Admin";

  store.activeShifts[shift.employeeCode] = shift;
  if (upperCode && upperCode !== shift.employeeCode) {
    store.activeShifts[upperCode] = shift;
  }

  if (existingAttIdx >= 0 && attRow) {
    store.attendance[existingAttIdx] = {
      ...attRow,
      checkOut: "—",
      status: "Present",
      classification: "PARTIAL_DAY",
    };
  }

  saveCRMStore(store);
  return true;
};

export const updateAttendanceRecordInStore = (record: AttendanceRecord) => {
  const store = getCRMStore();
  const index = store.attendance.findIndex((a) => a.id === record.id);
  if (index >= 0) {
    store.attendance[index] = record;
  } else {
    store.attendance = [record, ...store.attendance];
  }

  // If Admin clears checkOut on today's record, also reopen any COMPLETED activeShift so employee phone resumes
  const todayStr = new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const isToday = record.date === todayStr || (record.date && record.date.includes(todayStr.split(",")[0]));
  const isClearedCheckout = !record.checkOut || record.checkOut === "—" || record.checkOut.trim() === "";
  if (isToday && isClearedCheckout && record.status !== "Absent") {
    const shift = findActiveShiftInStore(store, record.employeeCode, record.employeeName);
    if (shift && shift.shiftState === "COMPLETED") {
      const nowTs = Date.now();
      shift.shiftState = record.status === "On Break" ? "ON_BREAK" : "ACTIVE";
      delete shift.checkOutTime;
      delete shift.checkOutTimestamp;
      shift.reopenedTimestamp = nowTs;
      shift._updatedTimestamp = nowTs;
      shift.lastActivityTimestamp = nowTs;
      shift.lastActivityDescription = "Shift Reopened by Admin";
      const upperCode = (record.employeeCode || "").trim().toUpperCase();
      store.activeShifts[shift.employeeCode] = shift;
      if (upperCode) store.activeShifts[upperCode] = shift;
    }
  }

  saveCRMStore(store);
  return true;
};

export const autoCheckOutAllActiveEmployeesInStore = (options?: { checkOutTime?: string }) => {
  const store = getCRMStore();
  const now = new Date();
  const todayStr = now.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" });
  const shiftEndTime = store.settings?.shiftEnd || "20:00"; // default 8:00 PM (20:00)
  const shiftStartTime = store.settings?.shiftStart || "08:00"; // default 8:00 AM (08:00)
  const requiredHours = Number(store.settings?.requiredDailyHours) || 12;

  // Capped checkout time logic:
  // If admin closes at 9:00 PM (or 10 PM) and shift ends at 8:00 PM,
  // the auto-checkout timestamp is capped at shiftEndTime ("20:00") so NO extra 1 hour overtime is counted!
  const currentFormattedTime = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  let targetCheckOutTime = shiftEndTime;

  if (options?.checkOutTime) {
    targetCheckOutTime = options.checkOutTime;
  } else {
    try {
      const [nowH, nowM] = currentFormattedTime.replace(/[^0-9:]/g, "").split(":").map(Number);
      const [seH, seM] = shiftEndTime.replace(/[^0-9:]/g, "").split(":").map(Number);
      const nowTotalMins = (nowH || 0) * 60 + (nowM || 0);
      const seTotalMins = (seH || 0) * 60 + (seM || 0);

      // If closing earlier than shift end (e.g. 6:30 PM), use early close time
      // If closing at or after shift end (e.g. 9:00 PM), CAP strictly at shiftEnd!
      if (nowTotalMins < seTotalMins) {
        targetCheckOutTime = currentFormattedTime;
      } else {
        targetCheckOutTime = shiftEndTime;
      }
    } catch {
      targetCheckOutTime = shiftEndTime;
    }
  }

  if (!store.activeShifts) store.activeShifts = {};
  if (!store.attendance) store.attendance = [];

  let count = 0;

  // 1. Process attendance records
  store.attendance = store.attendance.map((rec) => {
    if (rec.date === todayStr && rec.status === "Present") {
      const hasCheckedOut = rec.checkOut && rec.checkOut !== "—" && rec.checkOut.trim() !== "";
      // CRITICAL: Preserve existing manual checkout untouched!
      if (hasCheckedOut) {
        return rec;
      }

      count++;
      const checkInStr = rec.checkIn || shiftStartTime;

      // Calculate worked hours, strictly CAPPED at requiredHours (0 overtime)
      let worked = requiredHours;
      try {
        const [ciH, ciM] = checkInStr.replace(/[^0-9:]/g, "").split(":").map(Number);
        const [coH, coM] = targetCheckOutTime.replace(/[^0-9:]/g, "").split(":").map(Number);
        if (!isNaN(ciH) && !isNaN(coH)) {
          const diffMins = (coH * 60 + (coM || 0)) - (ciH * 60 + (ciM || 0));
          worked = Math.max(0, Math.min(requiredHours, Number((diffMins / 60).toFixed(1))));
        }
      } catch {
        worked = requiredHours;
      }

      const classification: AttendanceRecord["classification"] =
        worked >= requiredHours ? "FULL_DAY" : worked >= requiredHours / 2 ? "HALF_DAY" : "PARTIAL_DAY";

      return {
        ...rec,
        checkOut: targetCheckOutTime,
        workedHours: worked,
        overtimeHours: 0, // STRICTLY ZERO OVERTIME
        classification,
        status: "Present" as const,
      };
    }
    return rec;
  });

  // 2. Close active shifts for today
  Object.keys(store.activeShifts).forEach((empCode) => {
    const shift = store.activeShifts[empCode];
    if (shift && shift.date === todayStr && (shift.shiftState === "ACTIVE" || shift.shiftState === "ON_BREAK")) {
      shift.shiftState = "COMPLETED";
      shift.checkOutTime = targetCheckOutTime;
      shift.checkOutTimestamp = Date.now();
      if (shift.breakStartedAt) {
        shift.totalBreakSeconds = (shift.totalBreakSeconds || 0) + Math.max(0, Math.floor((Date.now() - shift.breakStartedAt) / 1000));
        shift.breakStartedAt = undefined;
      }
    }
  });

  saveCRMStore(store);
  return {
    success: true,
    checkedOutCount: count,
    checkOutTime: targetCheckOutTime,
  };
};
