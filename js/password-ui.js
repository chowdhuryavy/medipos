import { PASSWORD_RULES, checkPassword, passwordProblem } from "./password.js";
import { icon, esc } from "./core.js";

/**
 * Renders a new-password field (and optional confirm field) with an eye toggle and live rule checks.
 * Returns { valid(), value() } so the caller can enable its submit button.
 */
export function passwordFields(host, { confirm = true, label = "New password" } = {}) {
  host.innerHTML = `
    <label class="field"><span class="field-label">${esc(label)}</span>
      <span class="input-wrap">${icon("lock")}
        <input type="password" name="password" autocomplete="new-password" placeholder="New password" required />
        <button type="button" class="eye" data-eye aria-label="Show password">${icon("eye")}</button>
      </span></label>
    <div class="pw-req">
      <p class="pw-req-title">Your password must have:</p>
      <ul class="rules" aria-live="polite">
        ${PASSWORD_RULES.map((r) => `<li data-rule="${r.key}">${esc(r.label)}</li>`).join("")}
      </ul>
      <p class="rules-count" data-count aria-live="polite"></p>
    </div>
    ${confirm ? `
    <label class="field"><span class="field-label">Confirm new password</span>
      <span class="input-wrap">${icon("lock")}
        <input type="password" name="confirm" autocomplete="new-password" placeholder="Confirm new password" required />
        <button type="button" class="eye" data-eye aria-label="Show password">${icon("eye")}</button>
      </span></label>
      <p class="match" data-match aria-live="polite"></p>` : ""}`;

  const pw = host.querySelector('[name="password"]');
  const cf = host.querySelector('[name="confirm"]');
  const match = host.querySelector("[data-match]");
  const count = host.querySelector("[data-count]");

  const update = () => {
    const checks = checkPassword(pw.value);
    for (const c of checks) {
      host.querySelector(`[data-rule="${c.key}"]`)?.classList.toggle("ok", c.ok);
    }
    const met = checks.filter((c) => c.ok).length;
    count.textContent = `${met} of ${checks.length} requirements met`;
    count.className = `rules-count ${met === checks.length ? "ok" : ""}`;
    if (cf && match) {
      const filled = cf.value.length > 0;
      match.textContent = !filled ? "" : cf.value === pw.value ? "✓ Passwords match" : "✗ Passwords do not match";
      match.className = `match ${!filled ? "" : cf.value === pw.value ? "ok" : "bad"}`;
    }
    host.dispatchEvent(new CustomEvent("pwchange"));
  };
  pw.addEventListener("input", update);
  cf?.addEventListener("input", update);

  host.querySelectorAll("[data-eye]").forEach((btn) => btn.addEventListener("click", () => {
    const input = btn.parentElement.querySelector("input");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.innerHTML = icon(show ? "eyeOff" : "eye");
    btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  }));

  update();
  // The first thing still wrong, in plain words. Empty when the password can be used.
  const problem = () => {
    const rules = passwordProblem(pw.value);
    if (rules) return rules;
    if (cf && !cf.value) return "Confirm the new password.";
    if (cf && cf.value !== pw.value) return "The two passwords do not match.";
    return "";
  };
  return {
    value: () => pw.value,
    problem,
    valid: () => problem() === "",
  };
}
