// The client's Settings page: the Administration functions the super admin has ticked "Show to client", in the same layout.
// Functions that are not ticked are not shown here (see admin.js: tabShown, settingVisible and the refused buttons).
import { render as renderAdministration } from "./admin.js";

export async function render(el) {
  return renderAdministration(el);
}
