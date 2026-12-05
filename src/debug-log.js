const uxpFs = require("uxp").storage.localFileSystem;

let enabled = false;
let file = null;
let pending = Promise.resolve();

function setEnabled(value) {
  enabled = !!value;
}

function write(message, level) {
  if (!enabled) return Promise.resolve(null);
  const timestamp = new Date().toISOString();
  const append = async () => {
    if (!file) {
      const folder = await uxpFs.getDataFolder();
      file = await folder.createFile(
        `badge-badger-debug-${timestamp.replace(/[:.]/g, "-")}.log`,
        { overwrite: true }
      );
    }
    await file.write(`[${timestamp}] [${level}] ${message}\n`, { append: true });
    return file.nativePath;
  };
  // Serialize appends; a failed write must not block later attempts.
  pending = pending.then(append, append);
  return pending;
}

module.exports = { setEnabled, write };
