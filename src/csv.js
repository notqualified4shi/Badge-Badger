/**
 * csv.js — small, robust CSV parser. No dependencies, no Photoshop APIs.
 *
 * Handles:
 *  - quoted fields with embedded commas, quotes ("") and newlines
 *  - UTF-8 BOM
 *  - \r\n and \n line endings
 *  - whitespace trimmed around unquoted values
 */

/**
 * @typedef {Object} CsvData
 * @property {string[]} headers lowercased, trimmed header names
 * @property {string[]} rawHeaders original-case header names, same order
 * @property {Array<Object<string,string>>} rows one object per data row
 */

/**
 * Parse CSV text into headers + row objects.
 * @param {string} text raw file contents
 * @returns {CsvData}
 */
function parseCsv(text) {
  if (typeof text !== "string") throw new Error("CSV: expected text input.");
  // Strip UTF-8 BOM if present.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  /** @type {string[][]} */
  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;
  let fieldWasQuoted = false;

  const pushField = () => {
    // Trim whitespace only for unquoted fields; quoted fields are exact.
    record.push(fieldWasQuoted ? field : field.trim());
    field = "";
    fieldWasQuoted = false;
  };
  const pushRecord = () => {
    pushField();
    // Skip completely empty lines.
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } // escaped quote
        else inQuotes = false;
      } else {
        field += c;
      }
    } else if (c === '"' && field.trim() === "") {
      inQuotes = true;
      fieldWasQuoted = true;
      field = ""; // discard any leading spaces before the quote
    } else if (c === ",") {
      pushField();
    } else if (c === "\n") {
      pushRecord();
    } else if (c === "\r") {
      // ignore; the following \n (or field end) handles the break
      if (text[i + 1] !== "\n") pushRecord();
    } else {
      field += c;
    }
  }
  if (inQuotes) throw new Error("CSV: unterminated quoted field at end of file.");
  if (field !== "" || record.length > 0) pushRecord();

  if (records.length === 0) throw new Error("CSV: file is empty.");

  const rawHeaders = records[0].map((h) => h.trim().toLowerCase());
  const indexes = [];
  rawHeaders.forEach((header, i) => {
    if (header) {
      indexes.push(i);
    } else if (records.slice(1).some((record) => (record[i] || "").trim() !== "")) {
      throw new Error(`CSV: column ${i + 1} has data but no header.`);
    }
  });
  if (records.slice(1).some((record) =>
    record.slice(rawHeaders.length).some((value) => value.trim() !== "")
  )) {
    throw new Error("CSV: a row has data beyond the last header.");
  }
  const headers = indexes.map((i) => rawHeaders[i]);
  if (!headers.length) throw new Error("CSV: no column headers found.");
  const dupes = headers.filter((h, i) => headers.indexOf(h) !== i);
  if (dupes.length) throw new Error(`CSV: duplicate header(s): ${dupes.join(", ")}`);

  const rows = records.slice(1).map((rec) => {
    /** @type {Object<string,string>} */
    const row = {};
    headers.forEach((h, i) => { row[h] = rec[indexes[i]] !== undefined ? rec[indexes[i]] : ""; });
    return row;
  });

  const originalHeaders = indexes.map((i) => records[0][i].trim());

  return { headers, rawHeaders: originalHeaders, rows };
}

/** Quote a field only when the CSV format requires it. */
function csvField(value) {
  const s = value === undefined || value === null ? "" : String(value);
  return /[",\r\n]/.test(s) || s !== s.trim()
    ? '"' + s.replace(/"/g, '""') + '"'
    : s;
}

/**
 * Serialize CsvData back to CSV text. Header casing from the original file
 * is preserved via rawHeaders; values round-trip through csvField quoting.
 * @param {CsvData} data
 * @returns {string}
 */
function serializeCsv(data) {
  const headerRow =
    data.rawHeaders && data.rawHeaders.length === data.headers.length
      ? data.rawHeaders
      : data.headers;
  const lines = [headerRow.map(csvField).join(",")];
  for (const row of data.rows) {
    lines.push(data.headers.map((h) => csvField(row[h])).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

module.exports = { parseCsv, serializeCsv };
