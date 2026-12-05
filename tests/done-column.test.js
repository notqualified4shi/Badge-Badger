const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadModule(name, modules) {
  const context = {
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

function loadCsv() {
  return loadModule("csv.js", {});
}

test("serializeCsv round-trips quoting and preserves original header case", () => {
  const { parseCsv, serializeCsv } = loadCsv();
  const original = 'Name,Title\r\n"Smith, Jane",Engineer\r\nBob,"He said ""hi"""\r\n';
  const data = parseCsv(original);
  assert.equal(serializeCsv(data), original);
  // appended column serializes for every row
  data.headers.push("done");
  data.rawHeaders.push("done");
  data.rows[0].done = "done";
  const text = serializeCsv(data);
  assert.equal(parseCsv(text).rows[0].done, "done");
  assert.equal(parseCsv(text).rows[1].done, "");
});

function loadBatch() {
  return loadModule("batch.js", {
    photoshop: { core: { executeAsModal: async (fn) => fn() } },
    "./build.js": { buildBadge: async (doc) => doc },
    "./export.js": {
      exportDoc: async () => {},
      saveBuiltPsd: async () => {},
      filenameForRow: (cfg, row) => row.id
    },
    "./template.js": {
      openManagedDocument: async () => ({ doc: { closeWithoutSaving: async () => {} } }),
      closeManagedDocument: async () => {}
    },
    "./csv.js": loadCsv()
  });
}

function batchContext(csvData, csvWrites) {
  const noFolder = async () => { throw new Error("none"); };
  return {
    templateEntry: {},
    csvEntry: { write: async (text) => csvWrites.push(text) },
    csvData,
    photosFolder: {
      getEntries: async () => [
        { isFile: true, name: "E001.jpg" },
        { isFile: true, name: "E002.jpg" }
      ]
    },
    outputFolder: {
      getEntry: noFolder,
      createFolder: async () => ({ getEntry: noFolder, createFolder: async () => ({}) }),
      createFile: async () => ({ write: async () => {} })
    },
    cfg: {
      mode: "oneshot", idColumn: "id", photoMatchColumn: "id",
      markDone: true, doneColumn: "Done", doneValue: "printed",
      filenameMode: "column", filenameColumn: "id"
    },
    ui: { log() {}, progress() {}, setPaused() {} }
  };
}

test("runBatch skips rows already marked and marks new successes in the CSV", async () => {
  const { runBatch } = loadBatch();
  const { parseCsv } = loadCsv();
  const csvData = parseCsv("id,done\nE001,printed\nE002,\n");
  const csvWrites = [];
  const summary = await runBatch(batchContext(csvData, csvWrites));
  assert.equal(summary.alreadyDone, 1);
  assert.equal(summary.ok, 1);
  assert.equal(summary.skipped.length, 0);
  assert.equal(csvWrites.length, 1);
  const written = parseCsv(csvWrites[0]);
  assert.equal(written.rows[0].done, "printed"); // untouched earlier mark
  assert.equal(written.rows[1].done, "printed"); // newly marked
});

test("runBatch overwrites other status text instead of treating it as done", async () => {
  const { runBatch } = loadBatch();
  const { parseCsv } = loadCsv();
  const csvData = parseCsv("id,done\nE001,Print Needed\nE002,PRINTED\n");
  const csvWrites = [];
  const summary = await runBatch(batchContext(csvData, csvWrites));
  assert.equal(summary.alreadyDone, 1); // "PRINTED" matches case-insensitively
  assert.equal(summary.ok, 1);          // "Print Needed" is rebuilt
  const written = parseCsv(csvWrites[csvWrites.length - 1]);
  assert.equal(written.rows[0].done, "printed");
  assert.equal(written.rows[1].done, "PRINTED");
});

test("runBatch adds the done column when the CSV does not have one", async () => {
  const { runBatch } = loadBatch();
  const { parseCsv } = loadCsv();
  const csvData = parseCsv("id\nE001\nE002\n");
  const csvWrites = [];
  const summary = await runBatch(batchContext(csvData, csvWrites));
  assert.equal(summary.ok, 2);
  const written = parseCsv(csvWrites[csvWrites.length - 1]);
  assert.deepEqual([...written.headers], ["id", "done"]);
  assert.equal(written.rows[0].done, "printed");
  assert.equal(written.rows[1].done, "printed");
});

test("runBatch leaves the CSV untouched when marking is disabled", async () => {
  const { runBatch } = loadBatch();
  const { parseCsv } = loadCsv();
  const csvData = parseCsv("id,done\nE001,done\nE002,\n");
  const csvWrites = [];
  const ctx = batchContext(csvData, csvWrites);
  ctx.cfg.markDone = false;
  const summary = await runBatch(ctx);
  assert.equal(summary.ok, 2);           // marked row is NOT skipped
  assert.equal(summary.alreadyDone, 0);
  assert.equal(csvWrites.length, 0);
});

test("runBatch stops after a failed CSV write and restores the unsaved row status", async () => {
  const { runBatch } = loadBatch();
  const { parseCsv } = loadCsv();
  const data = parseCsv("id,done\nE001,Print Needed\nE002,\n");
  const ctx = batchContext(data, []);
  ctx.csvEntry.write = async () => { throw new Error("Access denied"); };
  const messages = [];
  ctx.ui.log = (message) => messages.push(message);
  const summary = await runBatch(ctx);
  assert.equal(summary.ok, 1);
  assert.equal(data.rows[0].done, "Print Needed");
  assert.equal(data.rows[1].done, "");
  assert.match(summary.markError, /row 2.*Access denied/);
  assert.ok(messages.some((message) => message.includes("Batch stopped")));
});
