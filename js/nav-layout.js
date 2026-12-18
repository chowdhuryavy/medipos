// Screen names, icons and colours, the sidebar groups and the phone bottom bar. The super admin arranges them in Navigation;
// settings/navigation holds the arrangement (see core.js navLayout). These are the defaults.
export const PAGES = {
  dashboard: "Dashboard",
  pos: "Sell",
  bills: "Bills",
  shift: "Cash shift",
  nightclose: "Night close",
  import: "Import products",
  activity: "Staff activity",
  prescriptions: "Prescriptions",
  reorder: "Reorder",
  expiryactions: "Expiry actions",
  aging: "Customer aging",
  vat: "VAT summary",
  alerts: "Alerts",
  staffsessions: "Staff sessions",
  deliveries: "WhatsApp deliveries",
  approvals: "Approval queue",
  livetoday: "Live today",
  branches: "Branches",
  refill: "Refill reminders",
  cyclecount: "Cycle count",
  whatsapp: "WhatsApp",
  phonebook: "Phonebook",
  inventory: "Inventory",
  purchasing: "Purchasing",
  partners: "Customers",
  accounting: "Accounting",
  reports: "Business reports",
  salesreports: "Till reports",
  returns: "Returns",
  admin: "Admin",
  settings: "Settings",
  superadmin: "Control centre",
};
export const PAGE_TITLE = { ...PAGES, pos: "Point of Sale", partners: "Customers & Suppliers", admin: "Administration", settings: "Settings" };
export const PAGE_ICON = {
  dashboard: "dashboard", pos: "cart", nightclose: "calendar", bills: "receipt", shift: "clock", import: "upload", activity: "history",
  reorder: "refresh", expiryactions: "calendar", aging: "wallet", vat: "file", alerts: "alert", staffsessions: "users", deliveries: "whatsapp", approvals: "check", livetoday: "sun", branches: "building", refill: "whatsapp", cyclecount: "sync",
  prescriptions: "pill", whatsapp: "whatsapp", phonebook: "phone", inventory: "inventory", purchasing: "truck",
  partners: "partners", accounting: "accounting", reports: "chart", salesreports: "currency", returns: "arrowLeft", admin: "admin", settings: "admin", superadmin: "shield",
};
// Each sidebar page has its own colour: a coloured tile behind its white icon.
export const PAGE_COLOR = {
  dashboard: "#0ea5e9", pos: "#22c55e", nightclose: "#0f766e", bills: "#f97316", shift: "#6366f1", import: "#a855f7", activity: "#64748b",
  reorder: "#0d9488", expiryactions: "#b45309", aging: "#db2777", vat: "#0369a1", alerts: "#dc2626", staffsessions: "#475569", deliveries: "#128C7E", approvals: "#16a34a", livetoday: "#38bdf8", branches: "#0f766e", refill: "#075E54", cyclecount: "#a16207",
  prescriptions: "#ec4899", whatsapp: "#25D366", phonebook: "#14b8a6", inventory: "#ca8a04", purchasing: "#65a30d",
  partners: "#2563eb", accounting: "#7c3aed", reports: "#78716c", salesreports: "#c026d3", returns: "#be123c", admin: "#1e3a8a", settings: "#1e3a8a", superadmin: "#0f766e",
};
export const MOBILE_MAX_TABS = 4;

// Sidebar sections: pages are grouped by what people do with them. Pages not listed here go under "More".
export const DEFAULT_NAV_GROUPS = [
  ["Today", ["dashboard", "livetoday", "alerts"]],
  ["Sell", ["pos", "bills", "shift", "returns", "prescriptions"]],
  ["Night close", ["nightclose"]],
  ["Stock", ["inventory", "import", "cyclecount", "reorder", "expiryactions", "purchasing"]],
  ["Customers & suppliers", ["partners", "phonebook"]],
  ["WhatsApp", ["whatsapp", "deliveries", "refill"]],
  ["Accounting & reports", ["accounting", "aging", "vat", "reports", "salesreports", "branches"]],
  ["Team & admin", ["approvals", "activity", "admin"]],
];
