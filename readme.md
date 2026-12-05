# Badge Badger

Badge Badger is  a Photoshop UXP plugin to batch create employee badges from a PSD template, a CSV file, and a folder of photos. The plugin only swaps **text content** and **photo contents**  never touching fonts, colors, sizes, or styling.

## Photoshop Versions used

| Thing             | Value                  | Why                                                                                                              |
| ----------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `manifestVersion` | **5**                  | Current manifest schema for all UXP hosts.                                                                       |
| `apiVersion`      | **2** (in `host.data`) | The modern modal JavaScript model; required for `executeAsModal`, which Photoshop mandates for document changes. |
| `host.minVersion` | **27.0**               | Photoshop 27.10. Manifest v5 + apiVersion 2 have been standard since PS 23.3, so 27.x is fully supported.        |

### Permissions Used

- `"localFileSystem": "fullAccess"` - the plugin must read your template PSD,
  CSV and photos, and write PSDs/exports/logs anywhere you choose on disk,
  outside the plugin's own sandbox folders. Full access also enables
  **persistent tokens**, which is how the panel remembers your four chosen
  paths between sessions without asking again.

No network, clipboard, or process-launch permissions are requested.

### One deviation from the brief, and why

The brief suggested ES modules. UXP does not reliably support
`<script type="module">`, so the code uses CommonJS (`require`/
`module.exports`) with one concern per file. Converting to ES modules or
TypeScript later is mechanical: swap `require` → `import` and
`module.exports` → `export`. JSDoc type comments are already in place.

The progress bar is a plain styled `div` instead of `sp-progressbar`, because
that widget is not reliably available across UXP versions. The settings icon
uses an SVG image in a Spectrum action button, aligned beside the page title.
Text buttons use native Spectrum UXP `sp-button` widgets, including their
keyboard, focus, and disabled behavior. Most other controls also use Spectrum
UXP widgets.

## Installing the plugin (Photoshop 27.10)

Use either installation method with the Badge Badger `.ccx` package:

- **PowerShell:** Put the `.ccx` file beside `install-plugin.ps1`, then run
  `.\install-plugin.ps1` in PowerShell. The script installs it for your
  Windows user. Restart Photoshop and find **Badge Badger** under the Plugins
  menu.
- **Creative Cloud:** With the Creative Cloud desktop app installed, double-
  click the `.ccx` package and follow the install prompt. Restart Photoshop
  if it is already open.

### Loading a development copy

Use either of these tools to load and debug a development copy:

#### Adobe UXP Developer Tool

1. Install the **UXP Developer Tool** (UDT) from Creative Cloud.
2. Start Photoshop, then start UDT.
3. In UDT, choose **Add Plugin…** and select this folder's `manifest.json`.
4. Click **••• → Load**. The **Badge Badger** panel appears in Photoshop (Plugins menu if it doesn't open by itself).
5. While testing, use **••• → Debug** to see `console.log` output, and
   **Watch** to auto-reload on file changes.

#### VS Code UXP Debugger

1. Install the
   [`jaroslavbereza.uxpdebugger`](https://marketplace.visualstudio.com/items?itemName=JaroslavBereza.uxpdebugger)
   extension from the VS Code Marketplace.
2. Open this plugin folder in VS Code and open `manifest.json`.
3. Open the **UXP Devtools** panel in the Activity Bar and choose **Add Plugin** (or **Add active manifest**).
4. Start Photoshop, then run **UXP: Load Plugin** from the Command Palette.
5. In the UXP Devtools panel, click **Debug** for Badge Badger to start debugging and set breakpoints.

To use the wider layout, drag the Badge Badger tab out of its dock. Resize the
floating panel as needed. Manifest size changes require unloading and loading
the plugin again.

## Preparing the template PSD

- One text layer per field, named `txt_<field>`: `txt_name`, `txt_title`,
  `txt_department`, `txt_id`.
- One **smart object** layer named `photo` where the picture goes, sized and
  positioned exactly how you want photos framed. Put it inside a clipping
  mask or frame if you want hard crop edges.
- Optional: color band layers named `color_blue`, `color_red`, … (or layer
  comps with those names). The plugin toggles visibility only.
- A sample lives in [sample/Badge-Template.psd](./sample/Badge-Template.psd).

## CSV format

- First row = headers. Defaults: `id,name,title,department,photo` with
  optional `color`.
- UTF-8 (BOM or not), Windows or Unix line endings, quoted fields with commas
  and `""` escapes all work. Accents and non-Latin scripts are preserved.
- Blank columns are ignored when they contain no data. Give any column that
  contains data a header.
- Optional per-row photo nudges: columns `photo_offset_x`, `photo_offset_y`
  (pixels) and `photo_scale` (percent, 100 = exact cover fit).
- A sample lives in [sample/Employees.csv](./sample/Employees.csv).

## Photo matching

- Select one **Photo search column** on the **Mapping** page. Its cells may
  contain filenames (`jane.jpg`), names (`Jane`), or IDs (`E001`); the plugin
  matches them against files in your photos folder, ignoring case and
  surrounding CSV whitespace.
- An exact filename wins. Otherwise the value must match a unique filename
  without its extension: `Jane` matches `Jane.jpg`. Ambiguous matches and
  missing or empty values skip the row; there is no separate ID fallback.
- The first scan suggests `photo`, then a name or ID column, when no column
  has been chosen. Confirm it in Mapping. Missing saved columns are flagged
  rather than silently replaced. A single template smart object is selected
  automatically.
- The selected column is saved with presets. Older filename/ID/value modes
  migrate to their corresponding search column.

## Remapping without renaming anything

Nothing forces you to rename layers or headers:

1. **Settings → Naming & text**: edit the text prefix, photo layer name,
   employee ID column, and color column/prefix. The filename pattern is under
   the **Export** page.
2. The template and CSV are scanned automatically once both are selected,
   whenever either is replaced, and when remembered files are restored on startup.
   Review the results on the **Mapping** page; no scan button is needed.
   Every text layer in the template is listed (not just prefixed ones) with a
   dropdown of CSV columns. The convention pre-fills the dropdowns; change
   any of them, or set “— none —”. Multiple layers can use the same CSV
   column. Unmapped layers are flagged. Text layer names must be unique;
   duplicate names are reported during the scan.
3. **Photo layer picker**: a dropdown of all smart objects found in the
   template appears after a scan.
4. **Settings → Presets**: save the entire configuration under a name, reload it later,
   and export/import it as JSON — one preset per badge template.
5. **Reset to defaults** restores the stock conventions.

## Output filenames

On the **Export** page, choose **CSV column + row number** and select a
column. For example, `Jane` becomes `Jane_0001`. The number makes names
distinct within a batch, but existing files with the same name can be
overwritten. Or choose **Custom pattern** to enter a filename using `{column}`
tokens. Only the column picker or pattern field for the selected mode is shown.
When the old default `{id}_{name}` cannot match the CSV, the scan switches to
column naming and logs its choice; verify it before running.

## Workflow modes

Choose a workflow mode on the **Export** page, alongside format, quality,
resolution, and output filenames. Photo controls remain on **Mapping**.

### Two-pass (default)
1. Press **Run batch**. Each row is built (text + photo placed, cover-fit)
   and saved as a PSD into `output/built/`. Nothing is exported yet.
2. Open any badge whose photo needs a nudge, adjust it, save the PSD.
3. Press **Export built badges**. Every PSD in `output/built/` is opened and
   exported to `output/export/` in your chosen format. **Nothing is
   rebuilt**, so your manual edits survive.

### One-shot
**Run batch** builds *and* exports each badge in a single pass with no manual
step. Output goes straight to `output/export/`.

### Pause per badge
After each badge's photo is placed, the batch stops with the document open.
Adjust the photo, then press **Continue** in the panel; the badge is exported
and the next row starts. **Cancel** works while paused too.

*How the pause works:* Photoshop requires document changes to run inside
`executeAsModal`, and the host UI is captive while a modal scope is open.
The batch therefore never holds one modal scope across rows — each badge runs
two short scopes (“build” and “export + close”), and the pause is simply an
awaited Promise *between* them, when no modal scope exists. That's why the
panel (and Photoshop) stay fully usable while paused.

## Completed-row tracking

The **Completed rows** section under **Settings** keeps a batch resumable.
When **Mark completed rows** is enabled (the default):

- After every badge that finishes successfully, the configured text (default
  `done`) is written into the chosen CSV column and the CSV file is saved
  immediately — so finished work is remembered even if the batch is
  cancelled or interrupted.
- The **Done column** dropdown lists the scanned CSV's columns. If the CSV
  has no marker column yet, the `New column: done` entry is offered and the
  column is added automatically on the first run.
- On the next run, any row whose done-column cell **equals the done text**
  (ignoring case) is skipped and counted as “already done” in the summary.
  Any other text does not block the row — so an existing status column
  (e.g. `Print Needed`) can be used directly: pick it as the done column and
  its value is replaced with the done text when the badge finishes.
- Clear a row's cell (or change it away from the done text) to rebuild that
  badge; untick the checkbox to rebuild everything without touching the CSV.
- If you change the done text between runs, rows marked with the old text
  are no longer treated as done.

Note: the CSV is rewritten by the plugin, so close it in Excel while a batch
runs, or Excel's file lock may prevent the mark from being saved. The plugin
reopens the selected CSV for writing using its full filesystem access. If a
mark cannot be saved, the batch stops and reports the affected badge; check
file permissions and close other apps using the CSV before retrying. That badge
may need to be marked manually to avoid rebuilding it.

## Buttons, cancel, errors

- Use **Next** and **Back** to move through the workflow. The gear opens
  **Settings**, with expandable naming and preset options. The gear
  is replaced by **Back** in the same top-right position to return to the
  previous workflow page.
- Buttons that can't work yet are disabled, with the reason in their tooltip
  (e.g. “Choose a CSV first.”). Errors and warnings pop up as **toasts** at
  the bottom of the panel (press the ✕ or click the toast to dismiss; they
  overlay the panel without blocking the controls underneath). Validation
  problems and some other errors also appear in inline error boxes on the
  File Picker and Export pages. Full activity messages go to the console and
  optional debug file.
- The Export action group hides disabled buttons. Continue appears only
  while paused, and Cancel appears while a job is running.
- **Settings → Debug: write activity to a log file** enables timestamped
  activity logging, off by default. The setting is remembered. Logs are
  stored in the plugin's data folder; the full path appears below the checkbox
  after the first message. A new file is created each plugin session, and
  disabling debug stops further appends without deleting existing logs.
  Logs can contain employee names and file paths.
- **Cancel** stops cleanly after the badge currently being processed.
- Validation runs before any batch: template/photo layer/mapping/CSV
  headers/output-folder writability are all checked, problems are listed
  inline on the Export page (and in the console/debug file), and the run
  refuses to start until they're fixed.
- A missing photo or failed row is **skipped and recorded**; the batch keeps
  going. The end-of-run summary (succeeded / skipped / why) is shown in the
  console/debug file and written to `badge-batch-log-<timestamp>.txt` in the output folder.
- Text overflow: the size steps down 0.5 pt at a time to the configurable
  minimum, and a warning naming the employee is logged.
- Scanning does not close an already-open template document. If an already-open
  built PSD is selected for pass 2, close it before export so its unsaved
  changes are not affected.

## Project structure

```
badge-batch/
  manifest.json       manifest v5, apiVersion 2, permissions
  index.html          panel markup (Spectrum UXP widgets)
  styles.css
  src/
    main.js           panel setup and event wiring
    config.js         default conventions, presets, remembered paths
    csv.js            CSV parser (pure JS, unit-testable)
    mapping.js        auto-mapping + warning analysis (pure JS)
    template.js       template scan + pre-flight validation   [Photoshop APIs]
    build.js          buildBadge, setText, placePhoto, color  [Photoshop APIs]
    export.js         save/export + pass 2                    [Photoshop APIs]
    batch.js          run loop, cancel, pause, log file       [Photoshop APIs]
    ui.js             feedback, progress, buttons, mapping table
    debug-log.js      optional serialized activity file logging
  sample/employees.csv
  TEMPLATE-CHECKLIST.md
```

Photoshop DOM/batchPlay calls are confined to `template.js`, `build.js`,
`export.js` and `batch.js`, so console errors you report are easy to localize.
batchPlay is used in exactly two places where the DOM has no equivalent:
replacing smart object contents (`placedLayerReplaceContents`) and saving PDF.

## Known sharp edges to test first

These are the spots most likely to need a tweak once you run it for real —
please test them early and send console output:

1. **Smart object cover-fit** (`placePhoto` in `src/build.js`): bounds math
   assumes `layer.bounds` reflects the content extent after replacement.
2. **Shrink-to-fit** uses rendered bounds growth as its overflow test, which
   is a heuristic for point text vs. paragraph text.
3. **PDF export** uses a batchPlay descriptor with the “High Quality Print”
   preset; preset names vary by install language.
