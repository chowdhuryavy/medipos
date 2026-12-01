import { db, doc, getDoc } from "./firebase.js";
import { esc } from "./core.js";
import { APP_NAME } from "./config.js";

// Public branding (app name, shop name, logo) readable before sign-in.
// Last known name and logo on this device, so the loading screen is right even when the network is slow.
const CACHE_KEY = "medipos.branding";
export const branding = { appName: "MediPOS", shopName: "", shopNameBn: "", logoUrl: "", brandColor: "", loadingStyle: "orbit", loadingMessage: "" };
try {
  Object.assign(branding, JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"));
} catch {
  /* storage unavailable or corrupt: use defaults */
}
// The shop name the user saved in settings; the product name only when no shop name is set.
export function shopLabel(settings = {}) {
  return settings?.shopName || branding.shopName || branding.appName || APP_NAME;
}
// English and Bangla shop name together, for invoices and reports, e.g. "MediPOS Pharmacy · মেডিপস ফার্মেসি".
export function shopNameFull(settings = {}) {
  const en = shopLabel(settings);
  const bn = String(settings?.shopNameBn || branding.shopNameBn || "").trim();
  return bn && bn !== en ? `${en} · ${bn}` : en;
}
// Show the cached shop name and logo on the tab straight away, before the network answers.
if (branding.shopName) document.title = branding.shopName;

export async function loadBranding() {
  try {
    const snap = await getDoc(doc(db, "branding", "public"));
    if (snap.exists()) {
      Object.assign(branding, snap.data());
      const { shopName, shopNameBn, appName, logoUrl, iconPng, brandColor, loadingStyle, loadingMessage } = branding;
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ shopName, shopNameBn, appName, logoUrl, iconPng, brandColor, loadingStyle, loadingMessage }));
      } catch {
        /* the logo may be too large to cache: the name still works */
      }
    }
  } catch (err) {
    console.warn("Branding unavailable:", err.message);
  }
  // The shop name from Settings is the name shown everywhere.
  if (branding.shopName) branding.appName = branding.shopName;
  if (branding.shopName) document.title = branding.shopName;
  applyBrandIcons();
  return branding;
}

function iconVersion() {
  const s = branding.iconPng || branding.logoUrl || "";
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The logo image, or the default icon tile when no logo has been uploaded. */
applyBrandIcons();

export const logoHtml = (fallbackIcon, cls = "brand-mark big") =>
  branding.logoUrl
    ? `<img class="brand-logo" src="${branding.logoUrl}" alt="${esc(branding.appName)} logo" />`
    : `<div class="${cls}">${fallbackIcon}</div>`;

/**
 * The saved logo is the browser tab icon, the phone home-screen icon and the installed app icon.
 * Without a logo the default icon stays.
 */
export function applyBrandIcons() {
  const head = document.head;
  const setLink = (rel, href, type) => {
    let link = head.querySelector(`link[rel="${rel}"]`);
    if (!link) {
      link = document.createElement("link");
      link.rel = rel;
      head.appendChild(link);
    }
    link.href = href;
    if (type) link.type = type;
  };
  const setMeta = (name, content) => {
    let m = head.querySelector(`meta[name="${name}"]`);
    if (!m) {
      m = document.createElement("meta");
      m.name = name;
      head.appendChild(m);
    }
    m.content = content;
  };
  if (branding.logoUrl) {
    const type = branding.logoUrl.match(/^data:([^;,]+)/)?.[1] || "image/png";
    // iPhone Safari cannot show a logo stored inside the page, so the tab icon is the same PNG address as the phone icon.
    setLink("icon", `/api/logo?favicon=1&v=${iconVersion()}`, "image/png");
    // A new version number in the address makes the phone fetch the new icon instead of its saved one.
    setLink("apple-touch-icon", `/api/logo?icon=1&v=${iconVersion()}`);
  }
  setMeta("apple-mobile-web-app-title", branding.appName || "MediPOS");
  setMeta("application-name", branding.appName || "MediPOS");
}
