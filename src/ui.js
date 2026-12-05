/**
 * ui.js — panel plumbing: navigation, feedback, progress bar, collapsible sections,
 * button enable/disable with reasons, picker helpers, mapping table render.
 * No Photoshop APIs.
 */

/* ------------------------------- log ---------------------------------- */

const debugLog = require("./debug-log.js");

/**
 * Report activity to the console and optional debug file. Errors and
 * warnings also surface as toasts so users see them even when the debug
 * log is disabled; pass { toast: false } to opt out.
 * @param {string} msg
 * @param {"info"|"ok"|"warn"|"err"} [level]
 * @param {{toast?: boolean}} [opts]
 */
function log(msg, level = "info", opts = {}) {
  // Mirror to the console so errors reach the UXP Developer Tool too.
  (level === "err" ? console.error : level === "warn" ? console.warn : console.log)(
    "Badge Badger:", msg
  );
  if (opts.toast !== false && (level === "err" || level === "warn")) {
    toast(msg, level);
  }
  debugLog.write(msg, level).then((path) => {
    if (path) document.getElementById("debugLogPath").textContent = path;
  }).catch((err) => {
    const message = `Debug log write failed: ${err.message}`;
    console.error("Badge Badger:", message);
    document.getElementById("debugLogPath").textContent = message;
  });
}

/* ------------------------------- toasts -------------------------------- */

const TOAST_DURATIONS = { err: 5000, warn: 4000, ok: 3000, info: 3000 };
const MAX_TOASTS = 3;
/** @type {Map<string, {el: Element, timer: *}>} message -> live toast */
const activeToasts = new Map();

function dismissToast(message) {
  const entry = activeToasts.get(message);
  if (!entry) return;
  clearTimeout(entry.timer);
  if (entry.el.parentNode) entry.el.parentNode.removeChild(entry.el);
  activeToasts.delete(message);
}

/**
 * Show a transient notification at the bottom of the panel. A repeated
 * message refreshes its timer instead of stacking; clicking dismisses.
 * @param {string} message
 * @param {"info"|"ok"|"warn"|"err"} [level]
 * @param {number} [duration] ms before auto-dismiss
 */
function toast(message, level = "info", duration) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const ms = duration || TOAST_DURATIONS[level] || 4000;
  const existing = activeToasts.get(message);
  if (existing) {
    clearTimeout(existing.timer);
    existing.timer = setTimeout(() => dismissToast(message), ms);
    return;
  }
  while (activeToasts.size >= MAX_TOASTS) {
    dismissToast(activeToasts.keys().next().value);
  }
  const el = document.createElement("div");
  el.className = `toast toast-${level}`;
  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;
  const close = document.createElement("span");
  close.className = "toast-close";
  close.textContent = "✕";
  close.addEventListener("click", () => dismissToast(message));
  el.appendChild(text);
  el.appendChild(close);
  // Fallback dismiss for hosts without pointer-events support, where the
  // whole toast intercepts clicks anyway.
  el.addEventListener("click", () => dismissToast(message));
  container.appendChild(el);
  activeToasts.set(message, { el, timer: setTimeout(() => dismissToast(message), ms) });
}

/* ---------------------------- inline errors ----------------------------- */

/** Show a message in an inline error block, or hide it when message is empty. */
function setInlineError(id, message) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message || "";
  el.classList.toggle("hidden", !message);
}

/* ----------------------------- progress ------------------------------- */

function setProgress(done, total) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  document.getElementById("progressRow").classList.toggle("hidden", total <= 0);
  document.getElementById("progressBar").style.width = pct + "%";
  document.getElementById("progressText").textContent =
    total > 0 ? `${done} / ${total}` : "";
}

/* ----------------------------- navigation ----------------------------- */

let lastContentPage = "files";

function showPage(name) {
  if (name !== "settings") lastContentPage = name;
  for (const page of document.querySelectorAll("[data-page]")) {
    page.classList.toggle("hidden", page.getAttribute("data-page") !== name);
  }
  document.getElementById("btnSettings").classList.toggle("hidden", name === "settings");
  document.getElementById("btnSettingsBack").classList.toggle("hidden", name !== "settings");
  for (const body of document.querySelectorAll(".page-body")) body.scrollTop = 0;
}

function initNavigation() {
  for (const button of document.querySelectorAll("[data-page-target]")) {
    button.addEventListener("click", () => showPage(button.getAttribute("data-page-target")));
  }
  document.getElementById("btnSettings").addEventListener("click", () => {
    showPage("settings");
  });
  document.getElementById("btnSettingsBack").addEventListener("click", () => {
    showPage(lastContentPage);
  });
  showPage("files");
}

/* --------------------------- collapsibles ------------------------------ */

function setSectionCollapsed(section, collapsed) {
  const header = section.querySelector(".section-header");
  section.classList.toggle("collapsed", collapsed);
  header.setAttribute("aria-expanded", collapsed ? "false" : "true");
  header.querySelector(".section-arrow").textContent = collapsed ? "▸" : "▾";
}

function initCollapsibles() {
  for (const section of document.querySelectorAll(".section")) {
    const header = section.querySelector(".section-header");
    const toggle = () => setSectionCollapsed(section, !section.classList.contains("collapsed"));
    header.addEventListener("click", toggle);
    header.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggle();
      }
    });
  }
}

/* ------------------------- buttons + reasons --------------------------- */

/**
 * Enable/disable a button, with a tooltip explaining why it is disabled.
 * @param {string} id @param {boolean} enabled @param {string} [reason]
 */
function setButtonState(id, enabled, reason) {
  const btn = document.getElementById(id);
  if (!btn) return;
  if (enabled) {
    btn.removeAttribute("disabled");
    btn.removeAttribute("title");
  } else {
    btn.setAttribute("disabled", "");
    if (reason) btn.setAttribute("title", reason);
    else btn.removeAttribute("title");
  }
}

/* ---------------------------- sp-picker -------------------------------- */
/* sp-picker option lists in UXP are a child <sp-menu slot="options"> of
   <sp-menu-item> elements. These helpers read/write by a value attribute so
   the rest of the code never deals with selectedIndex. */

/** @param {HTMLElement} picker @param {{value:string,label:string}[]} options */
function setPickerOptions(picker, options, selectedValue) {
  // IMPORTANT: never detach or recreate the <sp-menu> of a live <sp-picker>.
  // Photoshop's native widget keeps a reference to the menu node, and
  // removing it hard-crashes Photoshop (no JS exception) on the next paint.
  // Reuse the existing menu and only swap its items.
  let menu = picker.querySelector("sp-menu");

  // Skip the rebuild entirely when the option list is unchanged.
  if (menu) {
    const items = menu.querySelectorAll("sp-menu-item");
    const same =
      items.length === options.length &&
      options.every(
        (opt, i) =>
          items[i].getAttribute("value") === opt.value &&
          items[i].textContent === opt.label
      );
    if (same) {
      setPickerValue(picker, selectedValue);
      return;
    }
  }

  if (!menu) {
    menu = document.createElement("sp-menu");
    menu.setAttribute("slot", "options");
    picker.appendChild(menu);
  }
  while (menu.firstChild) menu.removeChild(menu.firstChild);
  options.forEach((opt) => {
    const item = document.createElement("sp-menu-item");
    item.setAttribute("value", opt.value);
    item.textContent = opt.label;
    menu.appendChild(item);
  });
  setPickerValue(picker, selectedValue);
}

/** @param {HTMLElement} picker @returns {string} value of the selected item */
function getPickerValue(picker) {
  const items = picker.querySelectorAll("sp-menu-item");
  const idx = picker.selectedIndex;
  if (idx !== undefined && idx !== null && idx >= 0 && items[idx]) {
    return items[idx].getAttribute("value") || "";
  }
  const sel = picker.querySelector("sp-menu-item[selected]");
  return sel ? sel.getAttribute("value") || "" : "";
}

/** Select the item whose value attribute matches. */
function setPickerValue(picker, value) {
  const items = [...picker.querySelectorAll("sp-menu-item")];
  items.forEach((item) => {
    if (item.getAttribute("value") === value) {
      item.setAttribute("selected", "");
    } else {
      item.removeAttribute("selected");
    }
  });
  picker.selectedIndex = items.findIndex((item) => item.getAttribute("value") === value);
}

/* --------------------------- mapping table ----------------------------- */

/**
 * Render the field-mapping table.
 * @param {Object<string,string>} mapping layerName -> column ("" = none)
 * @param {string[]} headers CSV columns
 * @param {{unmatchedLayers:string[], unusedColumns:string[]}} analysis
 * @param {(layerName:string, column:string)=>void} onChange
 */
function renderMappingTable(mapping, headers, analysis, onChange) {
  const container = document.getElementById("mappingTable");
  container.textContent = "";

  const heading = document.createElement("div");
  heading.className = "mapping-heading";
  const layerHeading = document.createElement("span");
  layerHeading.textContent = "Template text layer";
  const columnHeading = document.createElement("span");
  columnHeading.textContent = "CSV column";
  heading.appendChild(layerHeading);
  heading.appendChild(columnHeading);
  container.appendChild(heading);

  const options = [{ value: "", label: "— none —" }].concat(
    headers.map((h) => ({ value: h, label: h }))
  );

  let rowIndex = 0;
  for (const [layerName, column] of Object.entries(mapping)) {
    const row = document.createElement("div");
    row.className = "map-row";
    if (rowIndex % 2 === 1) row.classList.add("alt");
    rowIndex += 1;
    if (analysis.unmatchedLayers.includes(layerName)) row.classList.add("unmatched");

    const label = document.createElement("span");
    label.className = "layer-name";
    label.appendChild(document.createTextNode(layerName));
    if (!column) {
      const tag = document.createElement("span");
      tag.className = "tag tag-warn";
      tag.textContent = "unmapped";
      label.appendChild(tag);
    }
    row.appendChild(label);

    const picker = document.createElement("sp-picker");
    picker.setAttribute("size", "s");
    const rowOptions = column && !headers.includes(column)
      ? options.concat([{ value: column, label: `Missing: ${column}` }])
      : options;
    setPickerOptions(picker, rowOptions, column);
    picker.addEventListener("change", () => onChange(layerName, getPickerValue(picker)));
    row.appendChild(picker);

    container.appendChild(row);
  }

}

/* ----------------------------- file paths ------------------------------ */

/** Shorten long native paths from the middle so the end stays visible. */
function shortenPath(path, max = 48) {
  if (path.length <= max) return path;
  const keepEnd = Math.floor(max * 0.65);
  const keepStart = max - keepEnd - 1;
  return path.slice(0, keepStart) + "…" + path.slice(path.length - keepEnd);
}

function showPath(id, entry) {
  const el = document.getElementById(id);
  if (entry) {
    el.textContent = shortenPath(entry.nativePath || entry.name);
    el.classList.remove("empty");
  } else {
    el.textContent = "Not chosen";
    el.classList.add("empty");
  }
}

module.exports = {
  log,
  toast,
  setInlineError,
  setProgress,
  initNavigation,
  initCollapsibles,
  setButtonState,
  setPickerOptions,
  getPickerValue,
  setPickerValue,
  renderMappingTable,
  showPath
};
