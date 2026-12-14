// Approval queue: approvals waiting for the signed-in person, and their own requests (discounts, voids, returns,
// reopens and manual journal entries). The rules are set by the administrator in Admin → Approvals & limits.
import { renderQueue } from "../approval-queue.js";

export async function render(el) {
  await renderQueue(el, { title: "Approval queue" });
}
