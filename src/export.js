/**
 * export.js — saving built badges (pass 1) and exporting to final formats
 * (pass 2 / one-shot). Photoshop API calls live here; callers must already
 * be inside executeAsModal.
 */

const { action } = require("photoshop");
const uxpFs = require("uxp").storage.localFileSystem;
const { openManagedDocument, closeManagedDocument } = require("./template.js");

/** Characters Windows/macOS forbid in filenames, replaced with "_". */
function sanitizeFilename(name) {
  return name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "_") || "badge";
}

/**
 * Expand "{column}" tokens from a CSV row into a safe filename (no extension).
 * @param {string} pattern e.g. "{id}_{name}"
 * @param {Object<string,string>} row
 */
function filenameFromPattern(pattern, row) {
  const raw = pattern.replace(/\{([^}]+)\}/g, (_, key) => row[key.toLowerCase()] || "");
  return sanitizeFilename(raw);
}

function filenameForRow(cfg, row, index) {
  if (cfg.filenameMode === "column") {
    const value = row[cfg.filenameColumn];
    if (!value || !String(value).trim()) {
      throw new Error(`Filename column "${cfg.filenameColumn}" is empty.`);
    }
    return sanitizeFilename(`${value}_${String(index + 1).padStart(4, "0")}`);
  }
  return filenameFromPattern(cfg.pattern, row);
}

/**
 * Save a built badge as a PSD into the "built" folder (two-pass, pass 1).
 * @param {Document} doc
 * @param {Folder} builtFolder
 * @param {string} baseName sanitized, no extension
 */
async function saveBuiltPsd(doc, builtFolder, baseName) {
  const file = await builtFolder.createFile(baseName + ".psd", { overwrite: true });
  await doc.saveAs.psd(file, { embedColorProfile: true }, true);
  return file;
}

/**
 * Export a document to the configured final format.
 * @param {Document} doc
 * @param {Folder} exportFolder
 * @param {string} baseName sanitized, no extension
 * @param {Object} cfg Config (format, quality, resolution)
 */
async function exportDoc(doc, exportFolder, baseName, cfg) {
  // Optional PPI change. Width/height untouched; resample only metadata-wise
  // for formats that honor PPI (JPG/PDF). 0 means keep the template's PPI.
  const ppi = Number(cfg.resolution) || 0;
  if (ppi > 0 && doc.resolution !== ppi) {
    await doc.resizeImage(undefined, undefined, ppi);
  }

  const ext = cfg.format === "jpg" ? "jpg" : cfg.format === "pdf" ? "pdf" : "png";
  const file = await exportFolder.createFile(`${baseName}.${ext}`, { overwrite: true });

  if (cfg.format === "png") {
    await doc.saveAs.png(file, { compression: 6 }, true);
  } else if (cfg.format === "jpg") {
    // DOM JPG quality is 0–12; the panel uses 1–100 for familiarity.
    const q = Math.max(0, Math.min(12, Math.round((Number(cfg.quality) || 90) / 100 * 12)));
    await doc.saveAs.jpg(file, { quality: q, embedColorProfile: true }, true);
  } else if (cfg.format === "pdf") {
    // The DOM has no saveAs.pdf — batchPlay with the PDF save descriptor.
    const token = await uxpFs.createSessionToken(file);
    await action.batchPlay(
      [
        {
          _obj: "save",
          as: {
            _obj: "photoshopPDFFormat",
            pdfPresetFilename: "High Quality Print",
            pdfCompatibilityLevel: { _enum: "pdfCompatibilityLevel", _value: "pdf15" },
            pdfPreserveEditing: false
          },
          in: { _path: token, _kind: "local" },
          copy: true,
          lowerCase: true
        }
      ],
      {}
    );
  } else {
    throw new Error(`Unknown export format "${cfg.format}".`);
  }
  return file;
}

/**
 * Pass 2 of the two-pass mode: open every PSD in the "built" folder and
 * export it. Never rebuilds anything, so manual photo nudges survive.
 *
 * @param {Folder} builtFolder
 * @param {Folder} exportFolder
 * @param {Object} cfg
 * @param {Object} hooks { log(msg, level), progress(done,total), isCancelled():boolean }
 * @returns {Promise<{ok:number, failed:Array<{name:string, error:string}>}>}
 */
async function exportBuiltBadges(builtFolder, exportFolder, cfg, hooks) {
  const { core } = require("photoshop");
  const entries = await builtFolder.getEntries();
  const psds = entries.filter((e) => e.isFile && /\.psd$/i.test(e.name));
  if (!psds.length) {
    throw new Error(`No built PSDs found in "${builtFolder.nativePath}". Run pass 1 first.`);
  }

  const result = { ok: 0, failed: [] };
  let done = 0;
  hooks.progress(0, psds.length);

  for (const psd of psds) {
    if (hooks.isCancelled()) {
      hooks.log("Cancelled before " + psd.name, "warn");
      break;
    }
    try {
      // One modal scope per file keeps the panel responsive between files.
      await core.executeAsModal(
        async () => {
          const managed = await openManagedDocument(psd);
          if (!managed.openedByPlugin) {
            throw new Error("Close this PSD in Photoshop before exporting it.");
          }
          try {
            const base = psd.name.replace(/\.psd$/i, "");
            await exportDoc(managed.doc, exportFolder, base, cfg);
          } finally {
            await closeManagedDocument(managed);
          }
        },
        { commandName: `Badge Badger: export ${psd.name}` }
      );
      result.ok++;
      hooks.log(`Exported ${psd.name}`, "ok");
    } catch (e) {
      result.failed.push({ name: psd.name, error: e.message });
      hooks.log(`FAILED ${psd.name}: ${e.message}`, "err");
    }
    done++;
    hooks.progress(done, psds.length);
  }
  return result;
}

module.exports = {
  sanitizeFilename,
  filenameFromPattern,
  filenameForRow,
  saveBuiltPsd,
  exportDoc,
  exportBuiltBadges
};
