import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./firebase-admin.js";
import { httpError } from "./errors.js";
import { vercelConfig, vercelRequest } from "./vercel.js";

// The version number comes from the release commit message: "(1.1.47)" in the title, or "Version 1.1.47" in the body.
const versionOf = (text) => {
  const s = String(text);
  return (s.match(/\((\d+\.\d+\.\d+)\)/) || s.match(/version\s+(\d+\.\d+\.\d+)/i) || [])[1] || "";
};

// Version numbers saved at deploy time (releases/{commit}), keyed by commit. Empty if they cannot be read.
async function recordedVersions(shas) {
  const unique = [...new Set(shas.filter(Boolean))];
  if (!unique.length) return {};
  try {
    const db = adminDb();
    const snaps = await db.getAll(...unique.map((sha) => db.collection("releases").doc(sha)));
    return Object.fromEntries(snaps.filter((s) => s.exists && s.data().version).map((s) => [s.id, s.data().version]));
  } catch (err) {
    console.warn("Release versions unavailable:", err.message);
    return {};
  }
}

// Recent production releases, newest first, one row per version.
// One page of releases, newest first. before is the cursor from the previous page (a time in milliseconds), or empty for the newest.
export async function listReleases({ before = null } = {}) {
  const { projectId } = vercelConfig();
  const params = { projectId, target: "production", limit: "15" };
  if (before) params.until = String(before);
  const data = await vercelRequest(`/v6/deployments?${new URLSearchParams(params)}`);
  const recorded = await recordedVersions((data.deployments || []).map((d) => d.meta?.githubCommitSha));
  const seen = new Set();
  const deployments = (data.deployments || [])
    .filter((d) => d.state === "READY" || d.readyState === "READY")
    .map((d) => {
      const message = String(d.meta?.githubCommitMessage || "");
      return { id: d.uid, created: d.created || d.createdAt || 0, version: recorded[d.meta?.githubCommitSha] || versionOf(message), commit: message.split("\n")[0].slice(0, 120) };
    })
    .filter((d) => { const key = d.version || d.id; if (seen.has(key)) return false; seen.add(key); return true; });
  return { deployments, next: data.pagination?.next || null };
}

// Makes an earlier production release live. Only the code changes: data and Firestore rules stay as they are.
export async function rollbackTo(adminUid, deploymentId) {
  if (!/^dpl_[A-Za-z0-9]+$/.test(deploymentId)) throw httpError(400, "Choose a valid release.");
  const { projectId } = vercelConfig();
  await vercelRequest(`/v10/projects/${encodeURIComponent(projectId)}/promote/${deploymentId}`, { method: "POST" });
  await adminDb().collection("audit").add({ action: "app.rollback", by: adminUid, details: { deploymentId }, at: FieldValue.serverTimestamp() });
  return { ok: true };
}
