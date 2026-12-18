// The shop settings fields, by section. Used by the Settings page and by the super admin's locked-settings list.
export const SHOP_FIELDS = [
  ["Shop profile", [
    ["shopName", "Shop name", "text"],
    ["shopNameBn", "Shop name in Bangla (printed on invoices and reports under the English name)", "text"],
    ["shopAddress", "Address", "text"],
    ["country", "Country (the shop's time zone is taken from it)", "country"],
    ["timezone", "Time zone (filled from the country; change it only if the shop needs another zone)", "text"],
    ["shopPhone", "Phone", "tel"],
    ["taxNumber", "Tax / licence number", "text"],
    ["receiptFooter", "Receipt footer message", "text"],
    ["emailFooter", "Footer line in emails", "text"],
  ]],
  ["Automatic night run", [
    ["nightRunEnabled", "Run the night close automatically at the time below", "bool"],
    ["nightRunTime", "Night run time, 24-hour (e.g. 02:00). The business date changes at this time and the previous day is closed then.", "text"],
    ["operationStart", "Operation start date. The business starts on this day, and earlier days are not processed. Leave empty to start from the first record.", "dmy"],
  ]],
  ["Money & tax", [
    ["currency", "Currency code (e.g. QAR, SAR, USD, AED, BDT)", "text"],
    ["currencySymbol", "Currency symbol shown on screens and receipts (e.g. ৳, ر.ق, $) — leave empty to use the code", "text"],
    ["defaultVatRate", "Default VAT %", "number"],
    ["allowCreditSales", "Allow sales on account (credit)", "bool"],
    ["allowPriceChange", "Let cashiers raise prices (lowest price is always enforced)", "bool"],
  ]],
  ["POS buttons", [
    ["posServiceButtons", "Show the mobile recharge and wallet buttons on the sale screen", "bool"],
    ["posTab1Active", "Show the first sale-screen button", "bool"],
    ["posTab1Label", "First button name", "text"],
    ["posTab1Categories", "Product categories for the first button (comma separated, e.g. Medicine, Syrup)", "text"],
    ["posTab2Active", "Show the second sale-screen button", "bool"],
    ["posTab2Label", "Second button name", "text"],
    ["posTab2Categories", "Product categories for the second button (comma separated). Empty = all other categories", "text"],
  ]],
  ["Printing", [
    ["defaultReceiptPaper", "Default paper when a check is closed (choose \"Ask each time\" to pick every time)", "paper"],
  ]],
  ["Numbering", [
    ["invoicePrefix", "Invoice prefix", "text"],
    ["invoiceStart", "Starting check number (the next check uses this number if it is higher than the last one used)", "number"],
    ["purchasePrefix", "Purchase prefix", "text"],
  ]],
  ["Password reset", [
    ["otpExpiryMinutes", "Reset code is valid for (minutes, 1–60)", "number"],
  ]],
  ["Security", [
    ["sessionTimeoutMinutes", "Sign staff out after this many minutes with no activity (0 = never)", "number"],
  ]],
  ["Inventory rules", [
    ["expiryWarnDays", "Warn this many days before expiry", "number"],
    ["floatWarnAmount", "Warn when a wallet or operator float falls below", "number"],
    ["defaultReorderLevel", "Default reorder level for new products", "number"],
  ]],
];
