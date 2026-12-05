const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function loadLogger(localFileSystem) {
  const context = {
    module: { exports: {} },
    require(name) {
      assert.equal(name, "uxp");
      return { storage: { localFileSystem } };
    }
  };
  vm.runInNewContext(
    readFileSync(path.join(__dirname, "..", "src", "debug-log.js"), "utf8"),
    context
  );
  return context.module.exports;
}

test("debug is opt-in and disabling it stops new writes", async () => {
  const writes = [];
  let foldersOpened = 0;
  const logger = loadLogger({
    async getDataFolder() {
      foldersOpened++;
      return {
        async createFile() {
          return {
            nativePath: "C:\\plugin-data\\debug.log",
            async write(text) { writes.push(text); }
          };
        }
      };
    }
  });
  assert.equal(await logger.write("not recorded", "info"), null);
  assert.equal(foldersOpened, 0);
  logger.setEnabled(true);
  await logger.write("recorded", "ok");
  logger.setEnabled(false);
  assert.equal(await logger.write("also not recorded", "err"), null);
  assert.equal(writes.length, 1);
  assert.match(writes[0], /^\[\d{4}-\d\d-\d\dT.*Z\] \[ok\] recorded\n$/);
});

test("concurrent messages append in order to one session file", async () => {
  let created = 0;
  let writing = false;
  const messages = [];
  const logger = loadLogger({
    async getDataFolder() {
      return {
        async createFile(name) {
          created++;
          assert.match(name, /^badge-badger-debug-[^:]+\.log$/);
          return {
            nativePath: "C:\\plugin-data\\debug.log",
            async write(text, options) {
              assert.equal(options.append, true);
              assert.equal(writing, false);
              writing = true;
              await new Promise((resolve) => setImmediate(resolve));
              messages.push(text);
              writing = false;
            }
          };
        }
      };
    }
  });
  logger.setEnabled(true);
  const paths = await Promise.all([
    logger.write("first", "info"),
    logger.write("second", "warn"),
    logger.write("third", "err")
  ]);
  assert.equal(created, 1);
  assert.deepEqual(paths, Array(3).fill("C:\\plugin-data\\debug.log"));
  assert.deepEqual(messages.map((text) => text.split("] ")[2].trim()), [
    "first", "second", "third"
  ]);
});

test("storage failures are reported and do not poison subsequent writes", async () => {
  let attempts = 0;
  const messages = [];
  const logger = loadLogger({
    async getDataFolder() {
      if (++attempts === 1) throw new Error("data folder unavailable");
      return {
        async createFile() {
          return {
            nativePath: "C:\\plugin-data\\debug.log",
            async write(text) {
              if (text.includes("failed append")) throw new Error("disk full");
              messages.push(text);
            }
          };
        }
      };
    }
  });
  logger.setEnabled(true);
  await assert.rejects(logger.write("failed create", "info"), /data folder unavailable/);
  await assert.rejects(logger.write("failed append", "info"), /disk full/);
  await logger.write("recovered", "ok");
  assert.equal(messages.length, 1);
  assert.match(messages[0], /\[ok\] recovered\n$/);
});
