// Asks for an approval and waits for an approver to complete it. Used by discounts, voids, returns and reopens.
// The server decides whether an approval is needed; when it is, the browser asks and waits here, then tries again.
import { db, doc, getDoc } from "./firebase.js";
import { post } from "./api.js";
import { openModal, esc } from "./core.js";

const LABEL = { discount: "discount", void: "void", return: "return", reopen: "reopen", journal: "journal entry" };

/** Runs `run(approvalId)`. If the server says an approval is needed, asks for one, waits, and tries once more. */
export async function withApproval(kind, payload, run) {
  try {
    return await run(null);
  } catch (err) {
    if (!err.data?.approvalRequired) throw err;
    const approvalId = await requestAndWait(kind, payload);
    return run(approvalId);
  }
}

/** Sends the request and waits until it is approved (resolves with the approval id) or rejected or cancelled (rejects). */
export async function requestAndWait(kind, payload) {
  const r = await post("/api/till", { action: "approval-request", kind, payload }, { secure: true });
  return waitForApproval(r.id, kind, r.needed);
}

export function waitForApproval(id, kind, needed = 1) {
  return new Promise((resolve, reject) => {
    let timer = null;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      fn(value);
    };
    openModal("Waiting for approval", `
      <p class="muted small">This ${esc(LABEL[kind] || kind)} needs ${needed} approval${needed > 1 ? "s" : ""}, given one after another by different people.
        Ask an approver to open Approvals and approve it. This screen updates by itself.</p>
      <p id="wa-state" class="badge warn">Waiting for the first approval</p>
      <div class="form-actions"><button class="btn ghost" type="button" id="wa-cancel">Cancel</button></div>`, (host, close) => {
      host.querySelector("#wa-cancel").addEventListener("click", () => { close(); finish(reject, new Error("Approval cancelled.")); });
      const tick = async () => {
        // Closed some other way: stop waiting, so nothing goes ahead without the person.
        if (!host.isConnected) return finish(reject, new Error("Approval cancelled."));
        try {
          const a = (await getDoc(doc(db, "approvals", id))).data() || {};
          if (a.status === "approved") { close(); return finish(resolve, id); }
          if (a.status === "rejected") { close(); return finish(reject, new Error("The approver rejected this request.")); }
          const st = host.querySelector("#wa-state");
          if (st) st.textContent = `${(a.approvals || []).length} of ${a.required || needed} approvals given`;
        } catch {
          // Briefly offline: keep waiting.
        }
      };
      timer = setInterval(tick, 3000);
      tick();
    }, { stack: true });
  });
}
