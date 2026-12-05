/**
 * main.js — panel setup and event wiring. Holds the app state and connects
 * the UI to config/csv/template/mapping/batch. No direct Photoshop calls
 * except through the modules that isolate them.
 */

const config = require("./src/config.js");
const { parseCsv } = require("./src/csv.js");
const { scanTemplate, validate } = require("./src/template.js");
const { autoMap, analyze } = require("./src/mapping.js");
const batch = require("./src/batch.js");
const { exportBuiltBadges } = require("./src/export.js");
const ui = require("./src/ui.js");
const debugLog = require("./src/debug-log.js");

const { localFileSystem: uxpFs, modes } = require("uxp").storage;

/** Central app state. */
const S = {
  /** @type {Object} current Config */
  cfg: config.loadConfig(),
  /** @type {?File} */ templateEntry: null,
  /** @type {?File} */ csvEntry: null,
  /** @type {?Folder} */ photosFolder: null,
  /** @type {?Folder} */ outputFolder: null,
  /** @type {?{headers:string[], rows:Object[]}} */ csvData: null,
  /** @type {?Object} ScanResult */ scan: null,
  running: false,
  scanning: false
};

const $ = (id) => document.getElementById(id);

/* ------------------------- config <-> UI binding ------------------------ */

/** sp-textfield id -> [cfg key, isNumber] */
const TEXT_FIELDS = {
  cfgTextPrefix: ["textLayerPrefix", false],
  cfgPhotoLayer: ["photoLayerName", false],
  cfgIdColumn: ["idColumn", false],
  cfgColorColumn: ["colorColumn", false],
  cfgColorPrefix: ["colorLayerPrefix", false],
  cfgMinSize: ["minTextSize", true],
  cfgQuality: ["quality", true],
  cfgResolution: ["resolution", true],
  cfgPattern: ["pattern", false],
  cfgDoneValue: ["doneValue", false]
};

/** sp-picker id -> cfg key */
const PICKER_FIELDS = {
  cfgEmptyField: "emptyField",
  cfgMode: "mode",
  cfgFormat: "format",
  cfgFilenameMode: "filenameMode"
};

/** Push every cfg value into the panel controls. */
function refreshConfigUI() {
  for (const [id, [key]] of Object.entries(TEXT_FIELDS)) {
    $(id).value = String(S.cfg[key]);
  }
  for (const [id, key] of Object.entries(PICKER_FIELDS)) {
    ui.setPickerValue($(id), String(S.cfg[key]));
  }
  $("cfgShrink").checked = !!S.cfg.shrinkToFit;
  $("cfgDebug").checked = !!S.cfg.debugLogging;
  $("cfgMarkDone").checked = !!S.cfg.markDone;
  updateDoneFieldState();
  debugLog.setEnabled(S.cfg.debugLogging);
  renderPhotoMatchPicker();
  renderFilenameColumnPicker();
}

/** The done-column fields only make sense while marking is enabled. */
function updateDoneFieldState() {
  if (S.cfg.markDone) $("cfgDoneValue").removeAttribute("disabled");
  else $("cfgDoneValue").setAttribute("disabled", "");
  renderDoneColumnPicker();
}

/**
 * Dropdown of CSV columns for the done marker. The configured column may
 * not exist in the CSV yet (it is created on the first run), so it is
 * offered as a "New column" entry.
 */
function renderDoneColumnPicker() {
  const picker = $("cfgDoneColumnPicker");
  const headers = S.csvData ? S.csvData.headers : [];
  const options = headers.map((header) => ({ value: header, label: header }));
  if (!headers.includes(S.cfg.doneColumn)) {
    options.push({
      value: S.cfg.doneColumn,
      label: headers.length ? `New column: ${S.cfg.doneColumn}` : "Scan a CSV first"
    });
  }
  ui.setPickerOptions(picker, options, S.cfg.doneColumn);
  if (S.csvData && S.cfg.markDone) picker.removeAttribute("disabled");
  else picker.setAttribute("disabled", "");
}

function bindConfigFields() {
  for (const [id, [key, isNumber]] of Object.entries(TEXT_FIELDS)) {
    $(id).addEventListener("change", (e) => {
      const raw = e.target.value;
      S.cfg[key] = isNumber ? Number(raw) || 0 : raw;
      config.saveConfig(S.cfg);
      if (key === "textLayerPrefix") renderMapping();
      updateButtons();
    });
  }
  for (const [id, key] of Object.entries(PICKER_FIELDS)) {
    $(id).addEventListener("change", () => {
      S.cfg[key] = ui.getPickerValue($(id));
      config.saveConfig(S.cfg);
      if (key === "filenameMode") renderFilenameColumnPicker();
      renderMapping();
      updateButtons();
    });
  }
  $("cfgShrink").addEventListener("change", (e) => {
    S.cfg.shrinkToFit = !!e.target.checked;
    config.saveConfig(S.cfg);
  });
  $("cfgMarkDone").addEventListener("change", (e) => {
    S.cfg.markDone = !!e.target.checked;
    config.saveConfig(S.cfg);
    updateDoneFieldState();
  });
  $("cfgDebug").addEventListener("change", (e) => {
    S.cfg.debugLogging = !!e.target.checked;
    config.saveConfig(S.cfg);
    debugLog.setEnabled(S.cfg.debugLogging);
    ui.log(S.cfg.debugLogging ? "Debug logging enabled." : "Debug logging disabled.");
  });
  $("cfgPhotoMatchColumnPicker").addEventListener("change", () => {
    S.cfg.photoMatchColumn = ui.getPickerValue($("cfgPhotoMatchColumnPicker"));
    config.saveConfig(S.cfg);
    renderMapping();
    updateButtons();
  });
  $("cfgFilenameColumnPicker").addEventListener("change", () => {
    S.cfg.filenameColumn = ui.getPickerValue($("cfgFilenameColumnPicker"));
    config.saveConfig(S.cfg);
  });
  $("cfgDoneColumnPicker").addEventListener("change", () => {
    S.cfg.doneColumn = ui.getPickerValue($("cfgDoneColumnPicker"));
    config.saveConfig(S.cfg);
  });
}

/* ----------------------------- file pickers ----------------------------- */

async function pickFile(key, pathElId, types) {
  const entry = await uxpFs.getFileForOpening({ types });
  if (!entry) return null;
  await config.rememberEntry(key, entry);
  ui.showPath(pathElId, entry);
  return entry;
}

async function pickFolder(key, pathElId) {
  const entry = await uxpFs.getFolder();
  if (!entry) return null;
  await config.rememberEntry(key, entry);
  ui.showPath(pathElId, entry);
  return entry;
}

function bindFilePickers() {
  $("btnPickTemplate").addEventListener("click", async () => {
    ui.setInlineError("filesError", "");
    try {
      const e = await pickFile("template", "pathTemplate", ["psd"]);
      if (e) {
        S.templateEntry = e;
        S.scan = null;
        renderMapping();
        renderPhotoLayerPicker();
        await rescan();
      }
      updateButtons();
    } catch (err) {
      ui.log(`Template pick failed: ${err.message}`, "err");
      ui.setInlineError("filesError", `Template pick failed: ${err.message}`);
    }
  });
  $("btnPickCsv").addEventListener("click", async () => {
    ui.setInlineError("filesError", "");
    try {
      const e = await pickFile("csv", "pathCsv", ["csv", "txt"]);
      if (e) {
        S.csvEntry = e;
        S.csvData = null;
        renderMapping();
        renderPhotoMatchPicker();
        renderFilenameColumnPicker();
        renderDoneColumnPicker();
        await rescan();
      }
      updateButtons();
    } catch (err) {
      ui.log(`CSV pick failed: ${err.message}`, "err");
      ui.setInlineError("filesError", `CSV pick failed: ${err.message}`);
    }
  });
  $("btnPickPhotos").addEventListener("click", async () => {
    ui.setInlineError("filesError", "");
    try {
      const e = await pickFolder("photos", "pathPhotos");
      if (e) S.photosFolder = e;
      updateButtons();
    } catch (err) {
      ui.log(`Photos folder pick failed: ${err.message}`, "err");
      ui.setInlineError("filesError", `Photos folder pick failed: ${err.message}`);
    }
  });
  $("btnPickOutput").addEventListener("click", async () => {
    ui.setInlineError("filesError", "");
    try {
      const e = await pickFolder("output", "pathOutput");
      if (e) S.outputFolder = e;
      updateButtons();
    } catch (err) {
      ui.log(`Output folder pick failed: ${err.message}`, "err");
      ui.setInlineError("filesError", `Output folder pick failed: ${err.message}`);
    }
  });
}

/** Restore remembered files/folders from earlier sessions. */
async function restoreEntries() {
  S.templateEntry = await config.recallEntry("template");
  S.csvEntry = await config.recallEntry("csv");
  S.photosFolder = await config.recallEntry("photos");
  S.outputFolder = await config.recallEntry("output");
  ui.showPath("pathTemplate", S.templateEntry);
  ui.showPath("pathCsv", S.csvEntry);
  ui.showPath("pathPhotos", S.photosFolder);
  ui.showPath("pathOutput", S.outputFolder);
}

/* -------------------------------- rescan -------------------------------- */

async function rescan() {
  if (!S.templateEntry || !S.csvEntry || S.scanning || S.running) return;
  S.scanning = true;
  updateButtons();
  try {
    ui.setInlineError("filesError", "");
    S.scan = null;
    S.csvData = null;
    renderMapping();
    renderPhotoMatchPicker();
    renderFilenameColumnPicker();
    renderDoneColumnPicker();
    renderPhotoLayerPicker();
    ui.log("Scanning template and CSV…");
    const text = await S.csvEntry.read();
    S.csvData = parseCsv(text);
    ui.log(`CSV: ${S.csvData.headers.length} columns, ${S.csvData.rows.length} rows.`, "ok");

    S.scan = await scanTemplate(S.templateEntry, S.cfg.colorLayerPrefix);
    const names = new Set();
    const duplicates = new Set();
    for (const layer of S.scan.textLayers) {
      if (names.has(layer.name)) duplicates.add(layer.name);
      names.add(layer.name);
    }
    if (duplicates.size) {
      throw new Error(`Text layer names must be unique for mapping: ${[...duplicates].join(", ")}.`);
    }
    const headers = S.csvData.headers;
    const suggestedColumn = ["name", "username", "id"].find((name) => headers.includes(name)) || headers[0];
    if (!S.cfg.filenameColumn && suggestedColumn) {
      S.cfg.filenameColumn = suggestedColumn;
    }
    if (S.cfg.filenameMode === "pattern" && S.cfg.pattern === "{id}_{name}" &&
        (!headers.includes("id") || !headers.includes("name"))) {
      S.cfg.filenameMode = "column";
      ui.log(`Using "${S.cfg.filenameColumn}" plus row number for output filenames. Change it on the Export page.`, "info");
    }
    if (!S.cfg.photoMatchColumn) {
      S.cfg.photoMatchColumn = ["photo", "name", "full name", "username", "id"]
        .find((name) => headers.includes(name)) || headers[0] || "";
    }
    if (!S.scan.smartObjects.some((layer) => layer.name === S.cfg.photoLayerName) &&
        S.scan.smartObjects.length === 1) {
      S.cfg.photoLayerName = S.scan.smartObjects[0].name;
      ui.log(`Using the only smart object, "${S.cfg.photoLayerName}", for photos.`, "info");
    }
    ui.log(
      `Template: ${S.scan.textLayers.length} text layers, ` +
      `${S.scan.smartObjects.length} smart objects, ` +
      `${S.scan.colorLayers.length} color layers.`,
      "ok"
    );

    // Auto-map by convention, preserving earlier manual choices.
    S.cfg.mapping = autoMap(
      S.scan.textLayers, S.csvData.headers, S.cfg.textLayerPrefix, S.cfg.mapping
    );
    config.saveConfig(S.cfg);
    refreshConfigUI();
    renderMapping();
    renderPhotoLayerPicker();
    renderPhotoMatchPicker();
  } catch (err) {
    S.scan = null;
    S.csvData = null;
    renderMapping();
    renderPhotoMatchPicker();
    renderFilenameColumnPicker();
    renderDoneColumnPicker();
    renderPhotoLayerPicker();
    ui.log(`Rescan failed: ${err.message}`, "err");
    ui.setInlineError("filesError",
      `Scan failed: ${err.message}\nChoose the template or CSV again to retry.`);
    $("mappingTable").textContent = `Scan failed: ${err.message}. Choose the template or CSV again to retry.`;
    console.error(err);
  } finally {
    S.scanning = false;
    updateButtons();
  }
}

function renderMapping() {
  if (!S.scan || !S.csvData) {
    const table = $("mappingTable");
    table.textContent = "";
    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = S.scanning
      ? "Scanning template and CSV..."
      : "Choose a template and a CSV to map fields.";
    table.appendChild(hint);
    $("mappingWarning").textContent = "";
    return;
  }
  const visibleMapping = {};
  for (const layer of S.scan.textLayers) {
    visibleMapping[layer.name] = S.cfg.mapping[layer.name] || "";
  }
  const analysis = analyze(visibleMapping, S.csvData.headers, S.cfg);
  ui.renderMappingTable(visibleMapping, S.csvData.headers, analysis, (layer, column) => {
    S.cfg.mapping[layer] = column;
    config.saveConfig(S.cfg);
    renderMapping(); // re-render to refresh warning flags
  });
  const stale = Object.keys(S.cfg.mapping).filter((name) =>
    S.cfg.mapping[name] && !S.scan.textLayers.some((layer) => layer.name === name)
  );
  $("mappingWarning").textContent = stale.length
    ? `Preset layers not in template: ${stale.join(", ")}.`
    : "";
}

function renderPhotoMatchPicker() {
  const picker = $("cfgPhotoMatchColumnPicker");
  const headers = S.csvData ? S.csvData.headers : [];
  const options = headers.map((header) => ({ value: header, label: header }));
  if (!headers.includes(S.cfg.photoMatchColumn)) {
    options.push({
      value: S.cfg.photoMatchColumn,
      label: headers.length ? `Missing: ${S.cfg.photoMatchColumn}` : "Scan a CSV first"
    });
  }
  ui.setPickerOptions(picker, options, S.cfg.photoMatchColumn);
  if (S.csvData) picker.removeAttribute("disabled");
  else picker.setAttribute("disabled", "");
}

function renderFilenameColumnPicker() {
  const columnMode = S.cfg.filenameMode === "column";
  $("filenameColumnWrap").classList.toggle("hidden", !columnMode);
  $("filenamePatternWrap").classList.toggle("hidden", columnMode);
  const picker = $("cfgFilenameColumnPicker");
  const headers = S.csvData ? S.csvData.headers : [];
  const options = headers.map((header) => ({ value: header, label: header }));
  if (!headers.includes(S.cfg.filenameColumn)) {
    options.push({
      value: S.cfg.filenameColumn,
      label: headers.length && S.cfg.filenameColumn ? `Missing: ${S.cfg.filenameColumn}` : "Scan a CSV first"
    });
  }
  ui.setPickerOptions(picker, options, S.cfg.filenameColumn);
  if (S.csvData && columnMode) picker.removeAttribute("disabled");
  else picker.setAttribute("disabled", "");
}

/** Dropdown of smart object layers, defaulting to the configured photo layer. */
function renderPhotoLayerPicker() {
  const wrap = $("photoLayerPickerWrap");
  if (!S.scan || !S.scan.smartObjects.length) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  const picker = $("cfgPhotoLayerPicker");
  ui.setPickerOptions(
    picker,
    S.scan.smartObjects.map((l) => ({ value: l.name, label: l.name })),
    S.cfg.photoLayerName
  );
}

/** Bound once at init (options are rebuilt on each rescan, listener is not). */
function bindPhotoLayerPicker() {
  const picker = $("cfgPhotoLayerPicker");
  picker.addEventListener("change", () => {
    S.cfg.photoLayerName = ui.getPickerValue(picker);
    $("cfgPhotoLayer").value = S.cfg.photoLayerName;
    config.saveConfig(S.cfg);
    updateButtons();
  });
}

/* -------------------------------- presets ------------------------------- */

function refreshPresetPicker() {
  const names = config.listPresetNames();
  ui.setPickerOptions(
    $("presetPicker"),
    names.length ? names.map((n) => ({ value: n, label: n })) : [{ value: "", label: "(no presets)" }],
    names[0] || ""
  );
}

function bindPresets() {
  $("btnSavePreset").addEventListener("click", () => {
    const name = $("presetName").value.trim();
    if (!name) { ui.log("Type a preset name first.", "warn"); return; }
    config.savePreset(name, S.cfg);
    refreshPresetPicker();
    ui.setPickerValue($("presetPicker"), name);
    ui.log(`Preset "${name}" saved.`, "ok");
  });
  $("btnLoadPreset").addEventListener("click", () => {
    const name = ui.getPickerValue($("presetPicker"));
    const cfg = name && config.loadPreset(name);
    if (!cfg) { ui.log("No preset selected.", "warn"); return; }
    S.cfg = cfg;
    config.saveConfig(S.cfg);
    refreshConfigUI();
    renderMapping();
    ui.log(`Preset "${name}" loaded.`, "ok");
    updateButtons();
  });
  $("btnDeletePreset").addEventListener("click", () => {
    const name = ui.getPickerValue($("presetPicker"));
    if (!name) { ui.log("No preset selected.", "warn"); return; }
    config.deletePreset(name);
    refreshPresetPicker();
    ui.log(`Preset "${name}" deleted.`, "ok");
  });
  $("btnExportPreset").addEventListener("click", async () => {
    try {
      const name = ui.getPickerValue($("presetPicker")) || $("presetName").value.trim() || "badge-preset";
      if (await config.exportPresetToFile(S.cfg, name)) {
        ui.log(`Preset exported.`, "ok");
      }
    } catch (err) { ui.log(`Preset export failed: ${err.message}`, "err"); }
  });
  $("btnImportPreset").addEventListener("click", async () => {
    try {
      const imported = await config.importPresetFromFile();
      if (!imported) return;
      config.savePreset(imported.name, imported.config);
      S.cfg = imported.config;
      config.saveConfig(S.cfg);
      refreshPresetPicker();
      ui.setPickerValue($("presetPicker"), imported.name);
      refreshConfigUI();
      renderMapping();
      ui.log(`Preset "${imported.name}" imported and applied.`, "ok");
      updateButtons();
    } catch (err) { ui.log(`Preset import failed: ${err.message}`, "err"); }
  });
  $("btnResetDefaults").addEventListener("click", () => {
    S.cfg = config.freshConfig();
    config.saveConfig(S.cfg);
    refreshConfigUI();
    renderMapping();
    ui.log("Settings reset to defaults.", "ok");
    updateButtons();
  });
}

/* ------------------------------ run / batch ----------------------------- */

/** Validate everything; log problems; return true when clear to run. */
async function preflight() {
  const problems = await validate({
    templateEntry: S.templateEntry,
    csvData: S.csvData,
    photosFolder: S.photosFolder,
    outputFolder: S.outputFolder,
    scan: S.scan,
    cfg: S.cfg
  });
  if (problems.length) {
    ui.log("Cannot start — fix these first:", "err", { toast: false });
    for (const p of problems) ui.log("  • " + p, "err", { toast: false });
    ui.setInlineError("runError", "Cannot start — fix these first:\n• " + problems.join("\n• "));
    ui.toast("Cannot start — see the issues listed on this page.", "err");
    return false;
  }
  ui.setInlineError("runError", "");
  return true;
}

function batchUiHooks() {
  return {
    log: ui.log,
    progress: ui.setProgress,
    setPaused: (paused) => {
      ui.setButtonState("btnContinue", paused, "");
    },
    isCancelled: () => batch.state.cancelRequested
  };
}

function bindRunButtons() {
  $("btnPreview").addEventListener("click", async () => {
    if (S.running) return;
    if (!(await preflight())) return;
    S.running = true; updateButtons();
    try {
      await batch.buildFirstRow(ctx());
      ui.toast("Preview badge built — it is open in Photoshop.", "ok");
    } catch (err) {
      ui.log(`Preview failed: ${err.message}`, "err");
      ui.setInlineError("runError", `Preview failed: ${err.message}`);
      console.error(err);
    } finally {
      S.running = false; updateButtons();
    }
  });

  $("btnRun").addEventListener("click", async () => {
    if (S.running) return;
    if (!(await preflight())) return;
    S.running = true; updateButtons();
    try {
      const context = ctx();
      if (S.cfg.markDone) {
        try {
          const url = await uxpFs.getFsUrl(S.csvEntry);
          if (!url) throw new Error("CSV file URL unavailable");
          const entry = await uxpFs.getEntryWithUrl(String(url));
          if (!entry.isFile || entry.mode !== modes.readWrite) {
            throw new Error("CSV is not available for writing");
          }
          context.csvEntry = entry;
        } catch (err) {
          throw new Error(`Cannot open the CSV for writing: ${err.message}. Check its permissions or disable Mark completed rows.`);
        }
      }
      const summary = await batch.runBatch(context);
      if (summary && !summary.markError && summary.ok + (summary.alreadyDone || 0) === summary.total) {
        ui.toast(`Batch done: all ${summary.ok} badges completed.`, "ok");
      }
    } catch (err) {
      ui.log(`Batch failed: ${err.message}`, "err");
      console.error(err);
    } finally {
      ui.setProgress(0, 0);
      S.running = false; updateButtons();
    }
  });

  $("btnExportBuilt").addEventListener("click", async () => {
    if (S.running) return;
    if (!S.outputFolder) {
      ui.log("Choose an output folder first.", "warn");
      ui.setInlineError("runError", "Choose an output folder first.");
      return;
    }
    ui.setInlineError("runError", "");
    S.running = true;
    batch.state.cancelRequested = false;
    updateButtons();
    try {
      let built;
      try {
        built = await S.outputFolder.getEntry("built");
      } catch (_) {
        throw new Error(`No "built" folder in the output folder — run a two-pass batch first.`);
      }
      const exportFolder = await batch.ensureFolder(S.outputFolder, "export");
      const res = await exportBuiltBadges(built, exportFolder, S.cfg, batchUiHooks());
      ui.log(`Export pass done: ${res.ok} exported, ${res.failed.length} failed.`,
        res.failed.length ? "warn" : "ok");
      if (!res.failed.length) ui.toast(`Export pass done: ${res.ok} exported.`, "ok");
    } catch (err) {
      ui.log(`Export pass failed: ${err.message}`, "err");
      ui.setInlineError("runError", `Export pass failed: ${err.message}`);
      console.error(err);
    } finally {
      ui.setProgress(0, 0);
      S.running = false; updateButtons();
    }
  });

  $("btnCancel").addEventListener("click", () => {
    batch.requestCancel();
    ui.log("Cancel requested — finishing the current badge…", "warn");
    // If we're paused, let the loop resume so it can see the cancel flag.
    batch.continueFromPause();
  });

  $("btnContinue").addEventListener("click", () => {
    batch.continueFromPause();
  });
}

function ctx() {
  return {
    templateEntry: S.templateEntry,
    csvEntry: S.csvEntry,
    csvData: S.csvData,
    photosFolder: S.photosFolder,
    outputFolder: S.outputFolder,
    cfg: S.cfg,
    ui: batchUiHooks()
  };
}

/* --------------------------- button gatekeeping ------------------------- */

function updateButtons() {
  const busy = S.running || S.scanning;

  for (const id of ["btnPickTemplate", "btnPickCsv", "btnPickPhotos", "btnPickOutput"]) {
    ui.setButtonState(id, !busy, "");
  }

  let reason = "";
  if (!S.templateEntry) reason = "Choose a template PSD first.";
  else if (!S.csvEntry) reason = "Choose a CSV first.";
  else if (!S.photosFolder) reason = "Choose a photos folder first.";
  else if (!S.outputFolder) reason = "Choose an output folder first.";
  else if (!S.scan || !S.csvData) reason = S.scanning
    ? "Scanning template and CSV..."
    : "Template and CSV scan required. Choose the files again to retry.";
  const ready = !reason && !busy;
  ui.setButtonState("btnPreview", ready, reason);
  ui.setButtonState("btnRun", ready, reason);

  ui.setButtonState("btnExportBuilt",
    !!S.outputFolder && !busy,
    !busy && !S.outputFolder ? "Choose an output folder to export built badges." : "");
  ui.setButtonState("btnCancel", S.running, "");
}

/* --------------------------------- init --------------------------------- */

async function init() {
  try {
    ui.initNavigation();
    ui.initCollapsibles();
    bindConfigFields();
    bindFilePickers();
    bindPresets();
    bindRunButtons();
    bindPhotoLayerPicker();
    refreshConfigUI();
    refreshPresetPicker();
    await restoreEntries();
    await rescan();
    updateButtons();
    ui.log("Badge Badger ready.", "ok");
  } catch (err) {
    console.error("Badge Badger failed to initialize:", err);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
