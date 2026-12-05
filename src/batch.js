/**
 * batch.js — the run loop: preview, full batch, cancel, pause-per-badge,
 * logging and the end-of-run summary + log file.
 *
 * MODAL/PAUSE DESIGN (the part the spec asks to be explained):
 * Photoshop only allows document changes inside core.executeAsModal, and the
 * host UI is captive while a modal scope is open. So the loop NEVER holds one
 * modal scope across the whole batch. Instead each row runs small modal
 * scopes ("build", then "export+close"), and between them control returns to
 * the panel. Pause-per-badge simply awaits a Promise between those two
 * scopes; the panel stays fully usable because no modal scope is open while
 * waiting. Pressing Continue resolves the Promise and the next modal scope
 * starts. Cancel sets a flag that is checked between rows, so it always
 * finishes the current badge cleanly.
 */

const { core } = require("photoshop");
const { buildBadge } = require("./build.js");
const { saveBuiltPsd, exportDoc, filenameForRow } = require("./export.js");
const { openManagedDocument, closeManagedDocument } = require("./template.js");
const { serializeCsv } = require("./csv.js");

/** Mutable batch state, owned by this module. */
const state = {
  running: false,
  cancelRequested: false,
  paused: false,
  /** @type {?Function} resolves the pause Promise */
  _continueResolve: null
};

function requestCancel() {
  state.cancelRequested = true;
}

/** Called by the panel's Continue button. */
function continueFromPause() {
  if (state._continueResolve) {
    const r = state._continueResolve;
    state._continueResolve = null;
    state.paused = false;
    r();
  }
}

/** Await this between badges in pause mode. No modal scope is open here. */
function waitForContinue() {
  state.paused = true;
  return new Promise((resolve) => {
    state._continueResolve = resolve;
  });
}

/* --------------------------- photo matching --------------------------- */

/**
 * Index the photos folder once: by full filename and by basename (no ext),
 * both lowercased, so lookups are O(1) per row.
 * @param {Folder} photosFolder
 */
async function indexPhotos(photosFolder) {
  const byName = new Map();
  const byBase = new Map();
  const ambiguousBases = new Set();
  for (const entry of await photosFolder.getEntries()) {
    if (!entry.isFile) continue;
    const lower = entry.name.toLowerCase();
    byName.set(lower, entry);
    const base = lower.replace(/\.[^.]+$/, "");
    if (byBase.has(base)) ambiguousBases.add(base);
    else byBase.set(base, entry);
  }
  return { byName, byBase, ambiguousBases };
}

/**
 * Match the selected CSV column to a photo filename or unique basename.
 * @returns {?File} null when nothing matches
 */
function resolvePhoto(row, cfg, photoIndex) {
  const value = (row[cfg.photoMatchColumn] || "").trim().toLowerCase();
  if (!value) return null;
  const exact = photoIndex.byName.get(value);
  if (exact) return exact;
  if (photoIndex.ambiguousBases.has(value)) {
    throw new Error(`Multiple photos match "${row[cfg.photoMatchColumn]}"; include a file extension or use unique filenames.`);
  }
  return photoIndex.byBase.get(value) || null;
}

/* ----------------------------- run helpers ---------------------------- */

/** Get-or-create a subfolder of the output folder. */
async function ensureFolder(parent, name) {
  try {
    const existing = await parent.getEntry(name);
    if (existing && existing.isFolder) return existing;
  } catch (_) { /* doesn't exist yet */ }
  return await parent.createFolder(name);
}

/** Write the summary/log lines to a timestamped file in the output folder. */
async function writeLogFile(outputFolder, lines) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const file = await outputFolder.createFile(`badge-batch-log-${stamp}.txt`, {
    overwrite: true
  });
  await file.write(lines.join("\r\n"));
  return file;
}

/**
 * @typedef {Object} BatchContext
 * @property {File} templateEntry
 * @property {?File} csvEntry source CSV file, rewritten when marking rows done
 * @property {{headers:string[], rows:Object[]}} csvData
 * @property {Folder} photosFolder
 * @property {Folder} outputFolder
 * @property {Object} cfg Config
 * @property {Object} ui  { log(msg,lvl), progress(done,total), setPaused(bool) }
 */

/**
 * "Build first row only": builds one badge from row 0 and leaves the
 * document open in Photoshop for inspection. Nothing is saved or exported.
 * @param {BatchContext} ctx
 */
async function buildFirstRow(ctx) {
  const { csvData, cfg, ui } = ctx;
  const row = csvData.rows[0];
  const photoIndex = await indexPhotos(ctx.photosFolder);
  const photo = resolvePhoto(row, cfg, photoIndex);
  if (!photo) {
    throw new Error(
      `No photo found for the first row (${row[cfg.idColumn] || "?"}). ` +
      `Check the photo rule and the photos folder.`
    );
  }
  const base = filenameForRow(cfg, row, 0);
  await core.executeAsModal(
    async () => {
      const managed = await openManagedDocument(ctx.templateEntry);
      try {
        await buildBadge(managed.doc, row, cfg, photo, base + " (preview)", ui.log);
        // built doc is intentionally left open
      } finally {
        await closeManagedDocument(managed);
      }
    },
    { commandName: "Badge Badger: preview first row" }
  );
  ui.log(`Preview badge built for row 1 (${base}). It is open in Photoshop.`, "ok");
}

/**
 * The full batch. Behavior per mode:
 *  - twopass: build each row → save PSD into output/built → close.
 *  - oneshot: build → export to output/export → close.
 *  - pause:   build → (panel pause, doc open, user adjusts) → Continue →
 *             export → close → next row.
 * @param {BatchContext} ctx
 */
async function runBatch(ctx) {
  const { csvData, cfg, ui } = ctx;
  if (state.running) throw new Error("A batch is already running.");
  state.running = true;
  state.cancelRequested = false;

  const logLines = [];
  const log = (msg, lvl) => {
    ui.log(msg, lvl);
    logLines.push(`[${lvl || "info"}] ${msg}`);
  };

  const summary = { ok: 0, skipped: [], alreadyDone: 0, total: csvData.rows.length, markError: "" };

  // Done-column bookkeeping: ensure the column exists so it serializes for
  // every row, and skip rows that already carry a mark from an earlier run.
  const doneColumn = cfg.markDone
    ? String(cfg.doneColumn || "done").trim().toLowerCase()
    : "";
  if (doneColumn && !csvData.headers.includes(doneColumn)) {
    csvData.headers.push(doneColumn);
    if (csvData.rawHeaders) csvData.rawHeaders.push(doneColumn);
  }
  if (doneColumn) {
    for (const row of csvData.rows) {
      if (row[doneColumn] === undefined) row[doneColumn] = "";
    }
  }

  try {
    const photoIndex = await indexPhotos(ctx.photosFolder);
    const builtFolder = await ensureFolder(ctx.outputFolder, "built");
    const exportFolder = cfg.mode === "twopass" ? null : await ensureFolder(ctx.outputFolder, "export");

    ui.progress(0, csvData.rows.length);

    for (let i = 0; i < csvData.rows.length; i++) {
      if (state.cancelRequested) {
        log(`Cancelled after ${i} of ${csvData.rows.length} badges.`, "warn");
        break;
      }
      const row = csvData.rows[i];
      const rowLabel = `row ${i + 2} (${row[cfg.idColumn] || "?"})`; // +2 = header + 1-based

      if (doneColumn) {
        const cell = String(row[doneColumn] || "").trim().toLowerCase();
        const doneText = String(cfg.doneValue || "done").trim().toLowerCase();
        // Only an exact match counts as done — other text (e.g. a status
        // like "Print Needed") must not stop the row from being built.
        if (cell && cell === doneText) {
          summary.alreadyDone++;
          log(`Skipping ${rowLabel} — already marked "${String(row[doneColumn]).trim()}".`, "info");
          ui.progress(i + 1, csvData.rows.length);
          continue;
        }
      }

      // Per-row failures are recorded and skipped — never abort the batch.
      try {
        const photo = resolvePhoto(row, cfg, photoIndex);
        if (!photo) throw new Error("no matching photo file");
        const base = filenameForRow(cfg, row, i);

        // --- modal scope 1: build (and save, unless pausing first) ---
        /** @type {Document} stays open only in pause mode */
        let openDoc = null;
        await core.executeAsModal(
          async () => {
            const managed = await openManagedDocument(ctx.templateEntry);
            let doc;
            try {
              doc = await buildBadge(managed.doc, row, cfg, photo, base, log);
            } finally {
              await closeManagedDocument(managed);
            }
            if (cfg.mode === "pause") {
              openDoc = doc; // leave open for manual adjustment
            } else if (cfg.mode === "twopass") {
              try {
                await saveBuiltPsd(doc, builtFolder, base);
              } finally {
                await doc.closeWithoutSaving();
              }
            } else { // oneshot
              try {
                await exportDoc(doc, exportFolder, base, cfg);
              } finally {
                await doc.closeWithoutSaving();
              }
            }
          },
          { commandName: `Badge Badger: ${rowLabel}` }
        );

        // --- pause (no modal open) + modal scope 2: export & close ---
        if (cfg.mode === "pause" && openDoc) {
          log(`Paused on ${rowLabel} — adjust the photo, then press Continue.`, "info");
          ui.setPaused(true);
          await waitForContinue();
          ui.setPaused(false);
          await core.executeAsModal(
            async () => {
              try {
                await exportDoc(openDoc, exportFolder, base, cfg);
              } finally {
                await openDoc.closeWithoutSaving();
              }
            },
            { commandName: `Badge Badger: export ${rowLabel}` }
          );
        }

        summary.ok++;
        log(`OK ${rowLabel} → ${base}`, "ok");

        // Mark the row and rewrite the CSV right away, so completed work is
        // remembered even if the batch is cancelled or Photoshop crashes.
        if (doneColumn) {
          const previousValue = row[doneColumn];
          row[doneColumn] = cfg.doneValue || "done";
          try {
            if (!ctx.csvEntry) throw new Error("CSV file handle unavailable");
            await ctx.csvEntry.write(serializeCsv(csvData));
          } catch (e) {
            row[doneColumn] = previousValue;
            summary.markError = `Batch stopped: ${rowLabel} was built but could not be marked in the CSV: ${e.message}. Close the CSV in other apps and check file permissions before retrying.`;
            log(summary.markError, "err");
          }
        }
      } catch (e) {
        summary.skipped.push({ row: rowLabel, error: e.message });
        log(`SKIPPED ${rowLabel}: ${e.message}`, "err");
      }
      ui.progress(i + 1, csvData.rows.length);
      if (summary.markError) break;
    }

    // ----- summary -----
    const head = `Done: ${summary.ok} succeeded, ${summary.skipped.length} skipped, ` +
      (summary.alreadyDone ? `${summary.alreadyDone} already done, ` : "") +
      `${summary.total} rows total.`;
    log(head, summary.skipped.length || summary.markError ? "warn" : "ok");
    for (const s of summary.skipped) log(`  failed ${s.row}: ${s.error}`, "err");

    try {
      const logFile = await writeLogFile(ctx.outputFolder, logLines);
      ui.log(`Log written to ${logFile.name}`, "info");
    } catch (e) {
      ui.log(`Could not write log file: ${e.message}`, "err");
    }

    return summary;
  } finally {
    state.running = false;
    state.paused = false;
    state._continueResolve = null;
    ui.setPaused(false);
  }
}

module.exports = {
  state,
  requestCancel,
  continueFromPause,
  runBatch,
  buildFirstRow,
  ensureFolder,
  indexPhotos,
  resolvePhoto
};
