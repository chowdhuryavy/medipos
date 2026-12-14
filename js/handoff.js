// Passes a value from one screen to the next within this open page. It is kept in memory only, never in browser storage.
let resumeBillId = "";
export const setResumeBill = (id) => { resumeBillId = String(id || ""); };
export const takeResumeBill = () => { const id = resumeBillId; resumeBillId = ""; return id; };
