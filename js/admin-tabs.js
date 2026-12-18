// Administration tabs: which rule page each tab uses, the tab list, and the groups they sit in.
// Shared by the Administration page and the super admin page, so both show the same tabs.

export const TAB_PAGE = {
  users: "admin-staff", locked: "admin-staff", settings: "admin-settings", versions: "admin-settings", health: "admin-settings", buttons: "admin-settings",
  emailtest: "admin-email", lists: "admin-lists", discounts: "admin-discounts", roles: "admin-roles", branding: "admin-branding", hardware: "admin-settings", approvals: "admin-settings",
  reports: "admin-reports", backup: "admin-backup", reset: "admin-reset", integrations: "admin-integrations", whatsapp: "admin-integrations", audit: "admin-audit",
};
export const TABS = [
  ["users", "Staff", "userPlus"],
  ["locked", "Locked accounts", "lock"],
  ["settings", "Shop & rules", "building"],
  ["versions", "App version", "sync"],
  ["health", "App health", "shield"],
  ["emailtest", "Email test", "send"],
  ["lists", "Lists & payments", "accounting"],
  ["discounts", "Discounts", "accounting"],
  ["roles", "Role access", "shield"],
  ["branding", "Branding & email", "image"],
  ["reports", "Scheduled reports", "reports"],
  ["backup", "Daily backup", "download"],
  ["reset", "Reset data", "shield"],
  ["integrations", "Integrations", "send"],
  ["whatsapp", "WhatsApp", "send"],
  ["buttons", "Button style", "menu"],
  ["hardware", "Printer & cash drawer", "menu"],
  ["approvals", "Approvals & limits", "accounting"],
  ["audit", "Activity log", "search"],
];
export const GROUPS = [
  { key: "staff", label: "Staff & access", icon: "userPlus", tabs: ["users", "locked", "roles"] },
  { key: "shop", label: "Shop setup", icon: "building", tabs: ["settings", "lists", "discounts", "branding", "buttons", "hardware", "approvals"] },
  { key: "mail", label: "Email & reports", icon: "mail", tabs: ["emailtest", "reports", "backup", "integrations"] },
  { key: "system", label: "System", icon: "shield", tabs: ["versions", "health", "audit", "reset"] },
  { key: "whatsapp", label: "WhatsApp", icon: "whatsapp", tabs: ["whatsapp"] },
];
