// Runs on Vercel before each deploy (see vercel.json "buildCommand").
// Writes the release number from package.json into js/version.js and index.html.
// Only the version is shown; no build hash or date.
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";

if (!process.env.VERCEL) {
  console.log("Not on Vercel: version stamp skipped.");
  process.exit(0);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const version = pkg.version;

writeFileSync("js/version.js", `// Written by scripts/stamp-version.js on every deploy.\nexport const VERSION = ${JSON.stringify(version)};\n`);
writeFileSync("index.html", readFileSync("index.html", "utf8").replace(/__APP_VERSION__/g, version));
console.log("Version:", version);

// Records this release against its commit, so the Admin > App version list shows the number
// whatever the commit message says. A failure here never stops the deploy.
async function recordRelease(version) {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA;
  if (!sha || !process.env.FIREBASE_SERVICE_ACCOUNT) {
    console.log("Release not recorded: commit or Firebase setup missing in this build.");
    return;
  }
  try {
    const { initializeApp, cert, getApps } = await import("firebase-admin/app");
    const { getFirestore, FieldValue } = await import("firebase-admin/firestore");
    if (!getApps().length) initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
    await getFirestore().collection("releases").doc(sha).set({ version, recordedAt: FieldValue.serverTimestamp() }, { merge: true });
    console.log("Release recorded:", version);
  } catch (err) {
    console.warn("Release not recorded:", err.message);
  }
}
await recordRelease(version);
