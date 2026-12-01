// Keyboard shortcuts for the accounting page.
// "/" focuses the search box on the current tab. "n" opens a new manual entry (Vouchers tab).
// Alt + Left or Right moves to the previous or next tab. The listener removes itself when the page is left.
export function installShortcuts(root, go, tabKeys, options = {}) {
  const handler = (e) => {
    if (!root.isConnected) { document.removeEventListener("keydown", handler); return; }
    const typing = /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || "") || e.target?.isContentEditable;
    if (e.key === "/" && !typing) {
      const search = root.querySelector("input[type=search]");
      if (search) { e.preventDefault(); search.focus(); }
      return;
    }
    if (e.key === "n" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && options.onQuickEntry) {
      e.preventDefault();
      options.onQuickEntry();
      return;
    }
    if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      const current = root.querySelector(".tab.active")?.dataset.tab;
      const i = Math.max(0, tabKeys.indexOf(current));
      const step = e.key === "ArrowRight" ? 1 : tabKeys.length - 1;
      e.preventDefault();
      go(tabKeys[(i + step) % tabKeys.length]);
    }
  };
  // Replace the listener from an earlier visit, so keys never trigger twice.
  if (root._shortcutHandler) document.removeEventListener("keydown", root._shortcutHandler);
  root._shortcutHandler = handler;
  document.addEventListener("keydown", handler);
}
