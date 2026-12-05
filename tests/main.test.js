const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function setup(remembered = {}, scanError = null, exportBuiltBadges) {
  const controls = new Map();
  const scans = [];
  const logs = [];
  const picks = [];
  const progress = [];
  const inlineErrors = [];
  function element() {
    const classes = new Set();
    return {
      value: "",
      listeners: {},
      classList: {
        add(name) { classes.add(name); },
        remove(name) { classes.delete(name); },
        contains: (name) => classes.has(name),
        toggle(name, active) {
          if (active) classes.add(name);
          else classes.delete(name);
        }
      },
      setAttribute() {},
      removeAttribute() {},
      appendChild() {},
      addEventListener(name, callback) { this.listeners[name] = callback; }
    };
  }
  const cfg = {
    mapping: {}, filenameMode: "column", photoMatchColumn: "",
    idColumn: "id", photoLayerName: "photo"
  };
  const ui = {
    initNavigation() {}, initCollapsibles() {},
    setPickerValue(picker, value) { picker.value = value; },
    getPickerValue: (picker) => picker.value,
    setPickerOptions() {}, showPath() {}, setButtonState() {},
    renderMappingTable() {},
    toast() {}, setInlineError(id, message) { inlineErrors.push([id, message]); },
    setProgress(done, total) { progress.push([done, total]); },
    log(message) { logs.push(message); }
  };
  const modules = {
    "./src/config.js": {
      loadConfig: () => cfg,
      saveConfig() {}, listPresetNames: () => [],
      recallEntry: async (key) => remembered[key] || null,
      rememberEntry: async () => {}
    },
    "./src/csv.js": {
      parseCsv: () => ({ headers: ["name", "photo"], rows: [{ name: "Test" }] })
    },
    "./src/template.js": {
      validate: async () => [],
      async scanTemplate(entry) {
        scans.push(entry);
        if (scanError) throw scanError;
        return { textLayers: [], smartObjects: [], colorLayers: [] };
      }
    },
    "./src/mapping.js": { autoMap: () => ({}), analyze: () => ({}) },
    "./src/batch.js": { state: {} },
    "./src/export.js": { exportBuiltBadges },
    "./src/ui.js": ui,
    "./src/debug-log.js": { setEnabled() {} },
    uxp: { storage: {
      modes: { readWrite: "readWrite", readOnly: "readOnly" },
      localFileSystem: { getFileForOpening: async () => picks.shift() }
    } }
  };
  const context = {
    module: { exports: {} },
    require: (name) => {
      assert.ok(name in modules, name);
      return modules[name];
    },
    console: { error(message) { logs.push(String(message)); } },
    document: {
      readyState: "loading",
      addEventListener() {},
      createElement: element,
      getElementById(id) {
        if (!controls.has(id)) controls.set(id, element());
        return controls.get(id);
      }
    }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8") +
      "\nmodule.exports = { init, S };",
    context
  );
  return { ...context.module.exports, controls, scans, logs, picks, progress, inlineErrors, modules };
}

test("startup scans remembered template and CSV automatically", async () => {
  const template = {};
  const app = setup({ template, csv: { read: async () => "name,photo\nTest,test.jpg" } });
  await app.init();
  assert.deepEqual(app.scans, [template]);
  assert.ok(app.S.scan);
  assert.ok(app.S.csvData);
  assert.equal(app.S.cfg.photoMatchColumn, "photo");
  assert.equal(app.S.scanning, false);
});

test("scan waits for both files, reruns on replacement, and ignores cancelled picks", async () => {
  const app = setup();
  await app.init();
  assert.equal(app.scans.length, 0);
  const template = {};
  app.picks.push(template);
  await app.controls.get("btnPickTemplate").listeners.click();
  assert.equal(app.scans.length, 0);
  app.picks.push({ read: async () => "name,photo\nTest,test.jpg" });
  await app.controls.get("btnPickCsv").listeners.click();
  assert.deepEqual(app.scans, [template]);
  app.picks.push(null);
  await app.controls.get("btnPickCsv").listeners.click();
  assert.equal(app.scans.length, 1);
  const replacement = {};
  app.picks.push(replacement);
  await app.controls.get("btnPickTemplate").listeners.click();
  assert.deepEqual(app.scans, [template, replacement]);
});

test("automatic scan failure clears stale results and shows a retry message", async () => {
  const app = setup(
    { template: {}, csv: { read: async () => "name,photo" } },
    new Error("Unreadable template")
  );
  await app.init();
  assert.equal(app.S.scan, null);
  assert.equal(app.S.csvData, null);
  assert.equal(app.S.scanning, false);
  assert.match(app.controls.get("mappingTable").textContent, /Scan failed: Unreadable template/);
  assert.ok(app.logs.some((message) => message.includes("Rescan failed")));
});

test("filename mode shows only its matching input and preserves both values", async () => {
  const app = setup();
  await app.init();
  app.S.cfg.filenameColumn = "name";
  app.S.cfg.pattern = "{name}_badge";
  const mode = app.controls.get("cfgFilenameMode");
  const column = app.controls.get("filenameColumnWrap");
  const pattern = app.controls.get("filenamePatternWrap");
  assert.equal(column.classList.contains("hidden"), false);
  assert.equal(pattern.classList.contains("hidden"), true);
  mode.value = "pattern";
  mode.listeners.change();
  assert.equal(column.classList.contains("hidden"), true);
  assert.equal(pattern.classList.contains("hidden"), false);
  mode.value = "column";
  mode.listeners.change();
  assert.equal(column.classList.contains("hidden"), false);
  assert.equal(pattern.classList.contains("hidden"), true);
  assert.equal(app.S.cfg.filenameColumn, "name");
  assert.equal(app.S.cfg.pattern, "{name}_badge");
});

test("done column dropdown selection is stored in the config", async () => {
  const app = setup({ template: {}, csv: { read: async () => "name,photo\nTest,test.jpg" } });
  await app.init();
  const picker = app.controls.get("cfgDoneColumnPicker");
  picker.value = "photo";
  picker.listeners.change();
  assert.equal(app.S.cfg.doneColumn, "photo");
});

test("batch and export clear progress after completion or failure", async () => {
  const app = setup({}, null, async (_built, _folder, _cfg, hooks) => {
    hooks.progress(1, 1);
    return { ok: 1, failed: [] };
  });
  await app.init();
  app.modules["./src/batch.js"].runBatch = async ({ ui }) => {
    ui.progress(1, 2);
    throw new Error("Batch error");
  };
  await app.controls.get("btnRun").listeners.click();
  assert.deepEqual(app.progress, [[1, 2], [0, 0]]);

  app.S.outputFolder = { getEntry: async () => ({}) };
  app.modules["./src/batch.js"].ensureFolder = async () => ({});
  await app.controls.get("btnExportBuilt").listeners.click();
  assert.deepEqual(app.progress, [[1, 2], [0, 0], [1, 1], [0, 0]]);
});

test("batch reopens selected and remembered CSVs for writing only when marking is enabled", async () => {
  const csv = { read: async () => "name,photo\nTest,test.jpg" };
  const app = setup({ template: {}, csv });
  const writable = { isFile: true, mode: "readWrite" };
  const fs = app.modules.uxp.storage.localFileSystem;
  fs.getFsUrl = async (entry) => {
    assert.equal(entry, csv);
    return { toString: () => "file:/test.csv" };
  };
  fs.getEntryWithUrl = async (url) => {
    assert.equal(url, "file:/test.csv");
    return writable;
  };
  const entries = [];
  app.modules["./src/batch.js"].runBatch = async (ctx) => {
    entries.push(ctx.csvEntry);
    return { ok: 1, total: 1 };
  };
  await app.init();
  app.S.cfg.markDone = true;
  await app.controls.get("btnRun").listeners.click();
  app.S.cfg.markDone = false;
  await app.controls.get("btnRun").listeners.click();
  assert.deepEqual(entries, [writable, csv]);
});

test("batch does not run when CSV cannot be reopened for writing", async () => {
  const app = setup({ template: {}, csv: { read: async () => "name,photo" } });
  const fs = app.modules.uxp.storage.localFileSystem;
  fs.getFsUrl = () => "file:/test.csv";
  fs.getEntryWithUrl = async () => ({ isFile: true, mode: "readOnly" });
  let ran = false;
  app.modules["./src/batch.js"].runBatch = async () => { ran = true; };
  await app.init();
  app.S.cfg.markDone = true;
  await app.controls.get("btnRun").listeners.click();
  assert.equal(ran, false);
  assert.ok(app.logs.some((message) => message.includes("Cannot open the CSV for writing")));
  assert.ok(!app.inlineErrors.some(([id, message]) => id === "runError" && message));
});
