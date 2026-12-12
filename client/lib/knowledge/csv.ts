/**
 * Small RFC 4180 CSV reader for previewing uploads in the browser:
 * quoted fields (with embedded delimiters, newlines and "" escapes), CRLF/LF,
 * a UTF-8 BOM (Excel's "CSV UTF-8"), and comma / semicolon / tab delimiters
 * (European Excel exports use ";"). Parsing stops after `maxRows` data rows,
 * so a huge file never blocks the page; `totalRows` still counts every row.
 */
export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  totalRows: number;
  delimiter: "," | ";" | "\t";
}

function sniffDelimiter(firstLine: string): ParsedCsv["delimiter"] {
  const counts = { ",": 0, ";": 0, "\t": 0 } as Record<ParsedCsv["delimiter"], number>;
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch as ParsedCsv["delimiter"]] += 1;
  }
  const [best, hits] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return (hits > 0 ? best : ",") as ParsedCsv["delimiter"];
}

export function parseCsv(input: string, maxRows = 200): ParsedCsv {
  const text = input.replace(/^﻿/, "");
  const firstBreak = text.search(/\r?\n/);
  const delimiter = sniffDelimiter(firstBreak === -1 ? text : text.slice(0, firstBreak));

  const records: string[][] = [];
  let totalRows = -1; // the header row is not a data row
  let field = "";
  let record: string[] = [];
  let inQuotes = false;

  const endRecord = () => {
    record.push(field.trim());
    field = "";
    const blank = record.every((cell) => cell === "");
    if (!blank) {
      totalRows += 1;
      if (records.length <= maxRows) records.push(record);
    }
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.trim() === "") {
      field = "";
      inQuotes = true;
    } else if (ch === delimiter) {
      record.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
    } else {
      field += ch;
    }
  }
  if (field !== "" || record.length > 0) endRecord();

  const [headers = [], ...rows] = records;
  return { headers, rows, totalRows: Math.max(0, totalRows), delimiter };
}
