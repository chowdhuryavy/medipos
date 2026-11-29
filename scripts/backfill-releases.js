// One-time: saves the version of every past release (package.json at each commit) as releases/{commit},
// so the Admin > App version list shows numbers for releases made before deploys recorded them.
// Run from the repository folder with the Firebase service-account JSON in an environment variable:
//   FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)" node scripts/backfill-releases.js
import { execSync } from "node:child_process";
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw) {
  console.error("Set FIREBASE_SERVICE_ACCOUNT first.");
  process.exit(1);
}
if (!getApps().length) initializeApp({ credential: cert(JSON.parse(raw)) });
const db = getFirestore();

const shas = execSync("git log --format=%H -- package.json", { encoding: "utf8" }).split("\n").filter(Boolean);
let recorded = 0;
for (const sha of shas) {
  let version = "";
  try {
    version = JSON.parse(execSync(`git show ${sha}:package.json`, { encoding: "utf8" })).version;
  } catch {
    continue; // the file was missing or unreadable at that commit
  }
  if (!/^\d+\.\d+\.\d+$/.test(version || "")) continue;
  await db.collection("releases").doc(sha).set({ version, backfilled: true, recordedAt: FieldValue.serverTimestamp() }, { merge: true });
  recorded++;
}
console.log(`Recorded ${recorded} releases.`);
