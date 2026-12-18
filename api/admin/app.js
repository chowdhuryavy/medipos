import { handle, httpError, requireAdmin } from "../../server/http.js";
import { listReleases, rollbackTo } from "../../server/app-versions.js";

// One admin endpoint for app versions, to stay within the hosting plan's function limit.
export default handle(async (req) => {
  const admin = await requireAdmin(req, "admin-settings");
  const action = req.body?.action;
  if (action === "versions") {
    const before = Number(req.body?.before) || null;
    return listReleases({ before });
  }
  if (action === "rollback") return rollbackTo(admin.uid, String(req.body?.deploymentId || ""));
  throw httpError(400, "Unknown app action.");
});
