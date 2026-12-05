/**
 * config.js — default conventions, persisted config, presets.
 * Pure data + UXP storage. No Photoshop API calls here.
 */

const uxpFs = require("uxp").storage.localFileSystem;

/**
 * Every naming convention lives here, in one place, as the spec requires.
 * The panel edits a copy of this object; nothing else hardcodes a name.
 * @typedef {Object} Config
 */
const DEFAULTS = Object.freeze({
  // --- conventions ---
  textLayerPrefix: "txt_",     // text layers: txt_name, txt_title, ...
  photoLayerName: "photo",     // smart object layer that receives the photo
  photoMatchColumn: "",        // CSV value matched against a photo filename or basename
  idColumn: "id",              // employee identifier used in diagnostic messages
  colorColumn: "color",        // optional column driving color_<value> layers
  colorLayerPrefix: "color_",
  emptyField: "blank",         // "blank" | "hide"
  shrinkToFit: true,
  minTextSize: 6,              // pt — shrink-to-fit never goes below this
  // --- workflow ---
  mode: "twopass",             // "twopass" | "oneshot" | "pause"
  markDone: true,              // write doneValue into doneColumn after each badge
  doneColumn: "done",          // CSV column used to mark completed rows
  doneValue: "done",           // text written into doneColumn
  debugLogging: false,
  // --- export ---
  format: "png",               // "png" | "jpg" | "pdf"
  quality: 90,                 // JPG quality 1–100
  resolution: 0,               // PPI; 0 keeps the template's resolution
  filenameMode: "column",      // "column" with row number, or "pattern"
  filenameColumn: "",          // chosen from CSV after scan
  pattern: "{id}_{name}",      // output filename; any CSV column is a token
  // --- mapping (layerName -> csv column, "" = none). Filled after a scan. ---
  mapping: {}
});

const LS_CONFIG = "bb.config";
const LS_PRESETS = "bb.presets";
const LS_TOKEN_PREFIX = "bb.token."; // + template|csv|photos|output

/** @returns {Config} a deep, mutable copy of the defaults */
function freshConfig() {
  return JSON.parse(JSON.stringify(DEFAULTS));
}

function mergeConfig(saved) {
  const cfg = Object.assign(freshConfig(), saved);
  if (!Object.prototype.hasOwnProperty.call(saved, "filenameMode")) cfg.filenameMode = "pattern";
  if (saved.photoRule === "id") cfg.photoMatchColumn = cfg.idColumn;
  else if (saved.photoRule === "column") cfg.photoMatchColumn = saved.photoColumn || "photo";
  delete cfg.photoRule;
  delete cfg.photoColumn;
  return cfg;
}

/** Load the last-used config, merged over defaults so new keys get values. */
function loadConfig() {
  const cfg = freshConfig();
  try {
    const raw = localStorage.getItem(LS_CONFIG);
    if (raw) {
      Object.assign(cfg, mergeConfig(JSON.parse(raw)));
    }
  } catch (e) {
    console.error("Badge Badger: could not read saved config:", e);
  }
  return cfg;
}

/** @param {Config} cfg */
function saveConfig(cfg) {
  localStorage.setItem(LS_CONFIG, JSON.stringify(cfg));
}

/* ------------------------------ presets ------------------------------ */

/** @returns {Object<string, Config>} */
function readPresets() {
  try {
    return JSON.parse(localStorage.getItem(LS_PRESETS) || "{}");
  } catch (e) {
    console.error("Badge Badger: preset store corrupted, starting empty:", e);
    return {};
  }
}

function listPresetNames() {
  return Object.keys(readPresets()).sort();
}

/** @param {string} name @param {Config} cfg */
function savePreset(name, cfg) {
  const presets = readPresets();
  presets[name] = JSON.parse(JSON.stringify(cfg));
  localStorage.setItem(LS_PRESETS, JSON.stringify(presets));
}

/** @param {string} name @returns {Config|null} */
function loadPreset(name) {
  const p = readPresets()[name];
  if (!p) return null;
  return mergeConfig(p);
}

/** @param {string} name */
function deletePreset(name) {
  const presets = readPresets();
  delete presets[name];
  localStorage.setItem(LS_PRESETS, JSON.stringify(presets));
}

/** Export one preset as a JSON file the user picks. @param {Config} cfg */
async function exportPresetToFile(cfg, name) {
  const file = await uxpFs.getFileForSaving(`${name || "badge-preset"}.json`, {
    types: ["json"]
  });
  if (!file) return false;
  await file.write(JSON.stringify({ name, config: cfg }, null, 2));
  return true;
}

/** Import a preset JSON file. @returns {{name:string, config:Config}|null} */
async function importPresetFromFile() {
  const file = await uxpFs.getFileForOpening({ types: ["json"] });
  if (!file) return null;
  const text = await file.read();
  const data = JSON.parse(text); // throws loudly on bad JSON — intentional
  if (!data || typeof data.config !== "object") {
    throw new Error("That JSON file is not a Badge Badger preset.");
  }
  return {
    name: data.name || file.name.replace(/\.json$/i, ""),
    config: mergeConfig(data.config)
  };
}

/* --------------------- remembered file/folder tokens --------------------- */
/* UXP persistent tokens let the plugin reopen files/folders the user picked
   in earlier sessions without asking again. The token (an opaque string) is
   stored in localStorage; the entry is recovered on startup. */

/** @param {"template"|"csv"|"photos"|"output"} key */
async function rememberEntry(key, entry) {
  try {
    const token = await uxpFs.createPersistentToken(entry);
    localStorage.setItem(LS_TOKEN_PREFIX + key, token);
  } catch (e) {
    console.error(`Badge Badger: could not persist token for ${key}:`, e);
  }
}

/** @param {"template"|"csv"|"photos"|"output"} key */
async function recallEntry(key) {
  const token = localStorage.getItem(LS_TOKEN_PREFIX + key);
  if (!token) return null;
  try {
    return await uxpFs.getEntryForPersistentToken(token);
  } catch (e) {
    // The file may have moved or been deleted — treat as "not chosen".
    console.warn(`Badge Badger: saved ${key} entry is no longer valid.`);
    return null;
  }
}

module.exports = {
  DEFAULTS,
  freshConfig,
  loadConfig,
  saveConfig,
  listPresetNames,
  savePreset,
  loadPreset,
  deletePreset,
  exportPresetToFile,
  importPresetFromFile,
  rememberEntry,
  recallEntry
};
