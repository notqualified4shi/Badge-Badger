/**
 * build.js — builds one badge: duplicate template, set text, place photo,
 * drive color layers. Everything here talks to Photoshop and assumes the
 * caller is ALREADY inside core.executeAsModal (modal scopes cannot nest).
 *
 * Styling is never touched: text changes go through textItem.contents only,
 * and shrink-to-fit adjusts characterStyle.size alone.
 */

const { app, constants, action } = require("photoshop");
const uxpFs = require("uxp").storage.localFileSystem;
const { flattenLayers, findLayerByName } = require("./template.js");

/** @typedef {import('photoshop').Document} Document */

/**
 * Duplicate the open template document so the original is never modified.
 * @param {Document} templateDoc
 * @returns {Promise<Document>}
 */
async function duplicateTemplate(templateDoc, name) {
  return await templateDoc.duplicate(name);
}

/* ------------------------------- text -------------------------------- */

/**
 * Set text content on every mapped layer, with shrink-to-fit and the
 * empty-field behavior from the config.
 *
 * Overflow detection: the layer's rendered bounds in the *template* are the
 * designed extent. After new text is set, if the layer got wider (point text
 * grows sideways) or taller than its original box (plus a small tolerance),
 * the size is stepped down until it fits or hits cfg.minTextSize.
 *
 * @param {Document} doc
 * @param {Object<string,string>} row CSV row
 * @param {Object} cfg Config
 * @param {(msg:string, level?:string)=>void} log
 */
async function setTextLayers(doc, row, cfg, log) {
  for (const [layerName, column] of Object.entries(cfg.mapping)) {
    if (!column) continue;
    const layer = findLayerByName(doc, layerName);
    if (!layer) {
      log(`Text layer "${layerName}" missing in this build — skipped.`, "warn");
      continue;
    }
    const value = (row[column] !== undefined ? String(row[column]) : "").normalize("NFC");

    if (value === "") {
      if (cfg.emptyField === "hide") {
        layer.visible = false;
      } else {
        layer.textItem.contents = ""; // blank but visible
      }
      continue;
    }

    // Capture the designed extent BEFORE changing the text.
    const orig = layer.bounds;
    const origW = orig.right - orig.left;
    const origH = orig.bottom - orig.top;

    layer.textItem.contents = value; // content only — styling untouched

    if (cfg.shrinkToFit) {
      await shrinkToFit(layer, origW, origH, cfg, row, log);
    }
  }
}

/**
 * Step the text size down until the layer fits its original extent.
 * @param {*} layer text layer
 */
async function shrinkToFit(layer, maxW, maxH, cfg, row, log) {
  const TOLERANCE = 1.02; // 2% slack so rounding doesn't trigger shrinking
  const STEP = 0.5;       // pt per step — small, as the spec asks
  let size;
  try {
    size = layer.textItem.characterStyle.size;
  } catch (e) {
    log(`Could not read text size on "${layer.name}" — shrink-to-fit skipped.`, "warn");
    return;
  }
  let shrunk = false;
  const fits = () => {
    const b = layer.bounds;
    return (b.right - b.left) <= maxW * TOLERANCE && (b.bottom - b.top) <= maxH * TOLERANCE;
  };
  while (!fits() && size - STEP >= cfg.minTextSize) {
    size -= STEP;
    layer.textItem.characterStyle.size = size;
    shrunk = true;
  }
  if (shrunk) {
    const who = row[cfg.idColumn] || row[Object.keys(row)[0]] || "?";
    if (fits()) {
      log(`Shrunk "${layer.name}" to ${size}pt for ${who}.`, "warn");
    } else {
      log(`"${layer.name}" still overflows at minimum size ${cfg.minTextSize}pt for ${who}.`, "warn");
    }
  }
}

/* ------------------------------- photo ------------------------------- */

/**
 * Replace the photo smart object's contents and cover-fit it to the
 * placeholder's original frame. Non-destructive: the file becomes the new
 * smart object content; scaling happens on the smart object transform.
 *
 * Optional per-row nudges: CSV columns photo_offset_x, photo_offset_y (px)
 * and photo_scale (percent, 100 = cover fit) are applied if present.
 *
 * @param {Document} doc
 * @param {Object} cfg
 * @param {File} photoEntry
 * @param {Object<string,string>} row
 * @param {(msg:string, level?:string)=>void} log
 */
async function placePhoto(doc, cfg, photoEntry, row, log) {
  const layer = findLayerByName(doc, cfg.photoLayerName);
  if (!layer) throw new Error(`Photo layer "${cfg.photoLayerName}" not found.`);
  if (layer.kind !== constants.LayerKind.SMARTOBJECT) {
    throw new Error(`Layer "${cfg.photoLayerName}" is not a smart object.`);
  }

  // The placeholder's bounds in the template define the frame to cover.
  // Read from the document — never hardcoded.
  const target = layer.bounds;
  const targetW = target.right - target.left;
  const targetH = target.bottom - target.top;
  const targetCx = (target.left + target.right) / 2;
  const targetCy = (target.top + target.bottom) / 2;

  // batchPlay is needed here: the DOM has no "replace smart object contents".
  const token = await uxpFs.createSessionToken(photoEntry);
  await action.batchPlay(
    [
      {
        _obj: "select",
        _target: [{ _ref: "layer", _id: layer.id }],
        makeVisible: false
      },
      {
        _obj: "placedLayerReplaceContents",
        null: { _path: token, _kind: "local" }
      }
    ],
    {}
  );

  // Re-read bounds after replacement (content and transform may differ).
  const fresh = flattenLayers(doc.layers).find((l) => l.id === layer.id) || layer;
  let b = fresh.bounds;
  let w = b.right - b.left;
  let h = b.bottom - b.top;
  if (w <= 0 || h <= 0) throw new Error("Replaced photo has empty bounds.");

  // Cover fit: scale so BOTH dimensions reach the frame (crop, don't stretch).
  let scale = Math.max(targetW / w, targetH / h) * 100;

  // Optional per-row scale tweak.
  const rowScale = parseFloat(row["photo_scale"]);
  if (!isNaN(rowScale) && rowScale > 0) scale = scale * (rowScale / 100);

  await fresh.scale(scale, scale, constants.AnchorPosition.MIDDLECENTER);

  // Center on the frame, then apply optional per-row offsets.
  b = fresh.bounds;
  const dx = targetCx - (b.left + b.right) / 2 + (parseFloat(row["photo_offset_x"]) || 0);
  const dy = targetCy - (b.top + b.bottom) / 2 + (parseFloat(row["photo_offset_y"]) || 0);
  await fresh.translate(dx, dy);
}

/* ------------------------------- color ------------------------------- */

/**
 * Toggle color_<value> layers (or apply a matching layer comp). Visibility
 * only — never recoloring — so the template's design stays in control.
 */
async function applyColor(doc, row, cfg, log) {
  if (!cfg.colorColumn) return;
  const value = (row[cfg.colorColumn] || "").trim().toLowerCase();
  if (!value) return;

  const wanted = (cfg.colorLayerPrefix + value).toLowerCase();

  // 1) Try a layer comp with the exact name.
  try {
    for (const comp of doc.layerComps || []) {
      if (comp.name.toLowerCase() === wanted) {
        await comp.apply();
        return;
      }
    }
  } catch (e) { /* layer comps unavailable — fall through to layers */ }

  // 2) Toggle visibility of color_* layers.
  const colorLayers = flattenLayers(doc.layers).filter((l) =>
    l.name.toLowerCase().startsWith(cfg.colorLayerPrefix.toLowerCase())
  );
  if (!colorLayers.length) return;
  let found = false;
  for (const l of colorLayers) {
    const match = l.name.toLowerCase() === wanted;
    l.visible = match;
    if (match) found = true;
  }
  if (!found) {
    log(`No "${cfg.colorLayerPrefix}${value}" layer or comp in template — color left as-is.`, "warn");
    // Leave template default visible rather than hiding everything.
    for (const l of colorLayers) l.visible = true;
  }
}

/* ------------------------------ badge -------------------------------- */

/**
 * Build one badge document from the open template.
 * Caller must be inside executeAsModal.
 * @returns {Promise<Document>} the built, still-open document
 */
async function buildBadge(templateDoc, row, cfg, photoEntry, docName, log) {
  const doc = await duplicateTemplate(templateDoc, docName);
  try {
    await setTextLayers(doc, row, cfg, log);
    await placePhoto(doc, cfg, photoEntry, row, log);
    await applyColor(doc, row, cfg, log);
    return doc;
  } catch (e) {
    // Close the half-built doc so failures don't litter the workspace.
    try { await doc.closeWithoutSaving(); } catch (_) { /* already closed */ }
    throw e;
  }
}

module.exports = { buildBadge, duplicateTemplate, setTextLayers, placePhoto, applyColor };
