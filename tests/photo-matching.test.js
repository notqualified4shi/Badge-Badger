const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadModule(name, modules, globals = {}) {
  const context = {
    ...globals,
    module: { exports: {} },
    require(id) {
      assert.ok(id in modules, id);
      return modules[id];
    }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", name), "utf8"),
    context
  );
  return context.module.exports;
}

function loadBatch() {
  return loadModule("batch.js", {
    photoshop: {},
    "./build.js": {},
    "./export.js": {},
    "./template.js": {},
    "./csv.js": { serializeCsv: () => "" }
  });
}

test("one search column supports filenames, names, and IDs", async () => {
  const { indexPhotos, resolvePhoto } = loadBatch();
  const jane = { isFile: true, name: "Jane.jpg" };
  const id = { isFile: true, name: "E001.png" };
  const dotted = { isFile: true, name: "Jane.Smith.jpg" };
  const index = await indexPhotos({ getEntries: async () => [jane, id, dotted] });
  const cfg = { photoMatchColumn: "lookup", idColumn: "id" };
  for (const [value, expected] of [
    [" JANE.JPG ", jane], ["Jane", jane], ["e001", id], ["Jane.Smith", dotted],
    ["missing", null], ["", null], ["Jane.png", null]
  ]) {
    assert.equal(resolvePhoto({ lookup: value, id: "E001" }, cfg, index), expected);
  }
});

test("ambiguous basenames require an exact filename", async () => {
  const { indexPhotos, resolvePhoto } = loadBatch();
  const jpg = { isFile: true, name: "Jane.jpg" };
  const png = { isFile: true, name: "Jane.png" };
  const index = await indexPhotos({ getEntries: async () => [jpg, png] });
  const cfg = { photoMatchColumn: "lookup" };
  assert.throws(() => resolvePhoto({ lookup: "Jane" }, cfg, index), /Multiple photos match/);
  assert.equal(resolvePhoto({ lookup: "Jane.png" }, cfg, index), png);
});

test("saved settings and presets migrate all old matching modes to a column", async () => {
  const cases = [
    [{ photoRule: "column", photoColumn: "portrait_file", photoMatchColumn: "name" }, "portrait_file"],
    [{ photoRule: "id", idColumn: "employee_number", photoMatchColumn: "name" }, "employee_number"],
    [{ photoRule: "value", photoMatchColumn: "full name" }, "full name"],
    [{ photoMatchColumn: "lookup" }, "lookup"]
  ];
  for (const [saved, expected] of cases) {
    const config = loadModule("config.js", {
      uxp: { storage: { localFileSystem: {
        getFileForOpening: async () => ({
          name: "preset.json",
          read: async () => JSON.stringify({ config: saved })
        })
      } } }
    }, {
      localStorage: {
        getItem: (key) => JSON.stringify(key === "bb.presets" ? { Test: saved } : saved)
      },
      console
    });
    const imported = await config.importPresetFromFile();
    for (const cfg of [config.loadConfig(), config.loadPreset("Test"), imported.config]) {
      assert.equal(cfg.photoMatchColumn, expected);
      assert.equal("photoRule" in cfg, false);
      assert.equal("photoColumn" in cfg, false);
    }
  }
});

test("validation requires the chosen search column even when an ID column exists", async () => {
  const { validate } = loadModule("template.js", { photoshop: {} });
  const problems = await validate({
    templateEntry: {},
    csvData: { headers: ["id"], rows: [{ id: "E001" }] },
    photosFolder: {},
    outputFolder: {
      createFile: async () => ({ write: async () => {}, delete: async () => {} })
    },
    scan: { smartObjects: [{ name: "photo" }], textLayers: [] },
    cfg: {
      photoLayerName: "photo", photoMatchColumn: "missing", idColumn: "id",
      mapping: {}, filenameMode: "column", filenameColumn: "id"
    }
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Photo search column "missing" is missing/);
});
