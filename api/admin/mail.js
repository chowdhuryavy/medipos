import { handle, httpError, requireAdmin } from "../../server/http.js";
import { sendReportNow, sendTestEmail } from "../../server/admin-mail.js";
import { sendBackupNow } from "../../server/backup-job.js";
import { sendEmailDiagnostics } from "../../server/email-diagnostic.js";

// One admin endpoint for email actions, to stay within the hosting plan's function limit.
export default handle(async (req) => {
  const action = req.body?.action;
  const admin = await requireAdmin(req, action === "backup" ? "admin-backup" : action === "report" ? "admin-reports" : "admin-email");
  if (action === "test") return sendTestEmail(admin.uid);
  if (action === "report") return sendReportNow(req.body);
  if (action === "backup") return sendBackupNow();
  if (action === "diagnostic") return sendEmailDiagnostics(admin.uid); // temporary, see server/email-diagnostic.js
  throw httpError(400, "Unknown email action.");
});
