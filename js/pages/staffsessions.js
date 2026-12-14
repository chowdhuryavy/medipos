// Staff sessions: the Sessions view of Staff activity. Kept as its own menu item so each permission stays separate.
export { groupSessions } from "./activity.js";
import { render as renderActivity } from "./activity.js";

export async function render(el) {
  await renderActivity(el, "sessions");
}
