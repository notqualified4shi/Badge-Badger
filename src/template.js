/**
 * template.js — opens the template PSD to scan its layers, and validates
 * the whole setup before a batch is allowed to start.
 *
 * This file (plus build.js and export.js) is one of the few that talk to
 * Photoshop directly, so API breakage is easy to localize.
 */

const { app, core, constants } = require("photoshop");

/**
 * @typedef {Object} ScanResult
 * @property {Array<{name:string}>} textLayers       all text layers (any name)
 * @property {Array<{name:string}>} smartObjects     all smart object layers
 * @property {Array<{name:string}>} colorLayers      layers/groups whose name starts with the color prefix
 * @property {string[]} layerComps                   layer comp names
 * @property {{width:number, height:number, resolution:number}} docInfo
 */

/** Recursively collect every layer in a document. */
function flattenLayers(layers, out = []) {
  for (const layer of layers) {
    out.push(layer);
    if (layer.layers && layer.layers.length) flattenLayers(layer.layers, out);
  }
  return out;
}

/** Find a layer by exact name anywhere in the document. */
function findLayerByName(doc, name) {
  return flattenLayers(doc.layers).find((l) => l.name === name) || null;
}

/** Only close documents that were opened by this plugin. Caller must be modal. */
async function openManagedDocument(entry) {
  const existingIds = new Set(Array.from(app.documents, (doc) => doc.id));
  const doc = await app.open(entry);
  return { doc, openedByPlugin: !existingIds.has(doc.id) };
}

async function closeManagedDocument(managed) {
  if (managed.openedByPlugin) await managed.doc.closeWithoutSaving();
}

/**
 * Open the template read-only, inventory its layers, close it again.
 * Must NOT be called from inside another executeAsModal.
 * @param {File} templateEntry UXP file entry for the PSD
 * @param {string} colorPrefix e.g. "color_"
 * @returns {Promise<ScanResult>}
 */
async function scanTemplate(templateEntry, colorPrefix) {
  /** @type {ScanResult} */
  const result = {
    textLayers: [],
    smartObjects: [],
    colorLayers: [],
    layerComps: [],
    docInfo: { width: 0, height: 0, resolution: 0 }
  };

  await core.executeAsModal(
    async () => {
      const managed = await openManagedDocument(templateEntry);
      const doc = managed.doc;
      try {
        result.docInfo = {
          width: doc.width,
          height: doc.height,
          resolution: doc.resolution
        };
        for (const layer of flattenLayers(doc.layers)) {
          if (layer.kind === constants.LayerKind.TEXT) {
            result.textLayers.push({ name: layer.name });
          } else if (layer.kind === constants.LayerKind.SMARTOBJECT) {
            result.smartObjects.push({ name: layer.name });
          }
          if (
            colorPrefix &&
            layer.name.toLowerCase().startsWith(colorPrefix.toLowerCase())
          ) {
            result.colorLayers.push({ name: layer.name });
          }
        }
        try {
          // layerComps may not exist on older API surfaces; don't let that
          // break the whole scan.
          for (const comp of doc.layerComps || []) result.layerComps.push(comp.name);
        } catch (e) {
          console.warn("Badge Badger: could not read layer comps:", e);
        }
      } finally {
        await closeManagedDocument(managed);
      }
    },
    { commandName: "Badge Badger: scan template" }
  );

  return result;
}

/**
 * Pre-flight validation. Returns a list of human-readable problems;
 * an empty list means the batch may start.
 *
 * @param {Object} p
 * @param {?File}   p.templateEntry
 * @param {?Object} p.csvData   result of parseCsv()
 * @param {?Folder} p.photosFolder
 * @param {?Folder} p.outputFolder
 * @param {?ScanResult} p.scan
 * @param {Object}  p.cfg       current Config
 * @returns {Promise<string[]>}
 */
async function validate({ templateEntry, csvData, photosFolder, outputFolder, scan, cfg }) {
  const problems = [];

  if (!templateEntry) problems.push("Choose a template PSD.");
  if (!csvData) problems.push("Choose a CSV file.");
  if (!photosFolder) problems.push("Choose a photos folder.");
  if (!outputFolder) problems.push("Choose an output folder.");
  if (!scan) problems.push("Press Rescan so the template layers are known.");
  if (problems.length) return problems; // nothing below makes sense yet

  // Photo layer must exist and be a smart object.
  const photoOk = scan.smartObjects.some((l) => l.name === cfg.photoLayerName);
  if (!photoOk) {
    problems.push(
      `Photo layer "${cfg.photoLayerName}" was not found as a smart object in the template.`
    );
  }

  // Every mapped layer must exist in the template, and every mapped column
  // must exist in the CSV.
  const layerNames = new Set(scan.textLayers.map((l) => l.name));
  const headers = new Set(csvData.headers);
  for (const [layerName, column] of Object.entries(cfg.mapping)) {
    if (!column) continue; // "none" is fine
    if (!layerNames.has(layerName)) {
      problems.push(`Mapped text layer "${layerName}" no longer exists in the template. Rescan.`);
    }
    if (!headers.has(column)) {
      problems.push(`Mapped CSV column "${column}" is missing from the CSV. Rescan.`);
    }
  }

  if (!headers.has(cfg.photoMatchColumn)) {
    problems.push(`Photo search column "${cfg.photoMatchColumn}" is missing from the CSV. Choose a column in Mapping.`);
  }

  if (!csvData.rows.length) problems.push("The CSV has headers but no data rows.");

  // Filename pattern tokens must be real columns.
  if (cfg.filenameMode === "column") {
    if (!headers.has(cfg.filenameColumn)) problems.push("Choose an existing CSV column for output filenames on the Export page.");
  } else {
    const tokens = [...cfg.pattern.matchAll(/\{([^}]+)\}/g)].map((m) => m[1].toLowerCase());
    if (!tokens.length) problems.push("The filename pattern has no {column} tokens — all files would overwrite each other.");
    for (const t of tokens) {
      if (!headers.has(t)) problems.push(`Filename pattern token {${t}} is not a CSV column. Choose a filename column or update the custom pattern.`);
    }
  }

  // Output folder must be writable — prove it by writing and deleting a file.
  try {
    const probeName = `._bb_write_test_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const probe = await outputFolder.createFile(probeName, { overwrite: false });
    await probe.write("ok");
    await probe.delete();
  } catch (e) {
    problems.push(`Output folder is not writable: ${e.message}`);
  }

  return problems;
}

module.exports = { scanTemplate, validate, flattenLayers, findLayerByName, openManagedDocument, closeManagedDocument };
