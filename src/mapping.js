/**
 * mapping.js — convention-based auto-mapping between template text layers
 * and CSV columns, plus analysis for the panel's warning flags.
 * Pure logic, no Photoshop APIs.
 */

/**
 * Auto-map text layers to CSV columns using the prefix convention:
 * a layer "txt_name" maps to the column "name" (case-insensitive).
 * Layers that don't resolve get "" (= none) so the user can map by hand.
 *
 * @param {Array<{name:string}>} textLayers from scanTemplate()
 * @param {string[]} headers CSV headers (lowercased)
 * @param {string} prefix e.g. "txt_"
 * @param {Object<string,string>} [existing] previous mapping to preserve
 * @returns {Object<string,string>} layerName -> column ("" = none)
 */
function autoMap(textLayers, headers, prefix, existing = {}) {
  /** @type {Object<string,string>} */
  const mapping = {};
  const headerSet = new Set(headers);

  for (const layer of textLayers) {
    // A manual choice made earlier survives a rescan if still valid.
    const prev = existing[layer.name];
    if (prev !== undefined && (prev === "" || headerSet.has(prev))) {
      mapping[layer.name] = prev;
      continue;
    }
    const lower = layer.name.toLowerCase();
    let key = null;
    if (prefix && lower.startsWith(prefix.toLowerCase())) {
      key = lower.slice(prefix.length);
    } else {
      key = lower; // allow exact-name matches for unprefixed layers
    }
    mapping[layer.name] = headerSet.has(key) ? key : "";
  }
  return mapping;
}

/**
 * Figure out what to flag in the panel.
 * @param {Object<string,string>} mapping
 * @param {string[]} headers
 * @param {Object} cfg current Config (to exclude photo/color/id columns from "unused")
 * @returns {{unmatchedLayers:string[], unusedColumns:string[]}}
 */
function analyze(mapping, headers, cfg) {
  const unmatchedLayers = Object.entries(mapping)
    .filter(([, col]) => !col)
    .map(([layer]) => layer);

  const used = new Set(Object.values(mapping).filter(Boolean));
  // Columns consumed by other conventions are not "unused".
  used.add(cfg.photoMatchColumn);
  if (cfg.colorColumn) used.add(cfg.colorColumn);

  const unusedColumns = headers.filter((h) => !used.has(h));
  return { unmatchedLayers, unusedColumns };
}

module.exports = { autoMap, analyze };
