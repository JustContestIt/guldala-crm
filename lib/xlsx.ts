// One Excel sheet (.xlsx) for an export people open and read (Nikita 16.12.2026: the CSV opened as a plain grid): a green
// header that stays on top, filters on it, column widths, money with ₸, real dates, long notes wrapped. An .xlsx is a zip of
// a few XML files: written here with node:zlib, no library
import * as zlib from "node:zlib"; // a named { crc32 } import breaks vitest's start

export type XlsxColumn = { head: string; width: number; kind?: "text" | "int" | "money" | "date" | "wrap"; list?: string[] }; // list: a dropdown of values
export type XlsxCell = string | number | null; // a date is "YYYY-MM-DD"

const STYLE = { head: 1, text: 2, int: 3, money: 4, date: 5, wrap: 6 } as const;
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0 &quot;₸&quot;"/><numFmt numFmtId="165" formatCode="dd.mm.yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E6B48"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFDDE3DF"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="1" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"/></xf>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// XML text: escaped, without the control characters XML forbids (a pasted note may carry them)
const esc = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const colName = (i: number) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : "") + String.fromCharCode(65 + (i % 26));
const serial = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000 + 25_569; // Excel's day number

function cell(ref: string, v: XlsxCell, kind: XlsxColumn["kind"] = "text") {
  if (v === null || v === "") return `<c r="${ref}" s="${STYLE[kind]}"/>`; // empty, but with the row's line under it
  if (kind === "date" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return `<c r="${ref}" s="${STYLE.date}"><v>${serial(v)}</v></c>`;
  if (typeof v === "number" && (kind === "int" || kind === "money")) return `<c r="${ref}" s="${STYLE[kind]}"><v>${v}</v></c>`;
  return `<c r="${ref}" t="inlineStr" s="${kind === "wrap" ? STYLE.wrap : STYLE.text}"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
}

export function sheetXml(columns: XlsxColumn[], rows: XlsxCell[][]) {
  const last = `${colName(columns.length - 1)}${rows.length + 1}`;
  const head = columns.map((c, i) => `<c r="${colName(i)}1" t="inlineStr" s="${STYLE.head}"><is><t>${esc(c.head)}</t></is></c>`).join("");
  const body = rows.map((r, y) => `<row r="${y + 2}">${columns.map((c, x) => cell(`${colName(x)}${y + 2}`, r[x] ?? null, c.kind)).join("")}</row>`).join("");
  const lists = columns.flatMap((c, i) =>
    c.list ? [`<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${colName(i)}2:${colName(i)}5000"><formula1>"${esc(c.list.join(","))}"</formula1></dataValidation>`] : [],
  );
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join("")}</cols>
<sheetData><row r="1" ht="30" customHeight="1">${head}</row>${body}</sheetData>
<autoFilter ref="A1:${last}"/>${lists.length ? `<dataValidations count="${lists.length}">${lists.join("")}</dataValidations>` : ""}
</worksheet>`;
}

export function toXlsx(sheet: string, columns: XlsxColumn[], rows: XlsxCell[][]) {
  const name = esc(sheet.replace(/[[\]:*?/\\]/g, "").slice(0, 31));
  const last = `$${colName(columns.length - 1)}$${rows.length + 1}`;
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (inner: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;
  return zip([
    [
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    ],
    ["_rels/.rels", rels(rel("rId1", "officeDocument", "xl/workbook.xml"))],
    [
      "xl/workbook.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets>` +
        `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${name}'!$A$1:${last}</definedName></definedNames></workbook>`,
    ],
    ["xl/_rels/workbook.xml.rels", rels(rel("rId1", "worksheet", "worksheets/sheet1.xml") + rel("rId2", "styles", "styles.xml"))],
    ["xl/styles.xml", STYLES],
    ["xl/worksheets/sheet1.xml", sheetXml(columns, rows)],
  ]);
}

// The first sheet of an .xlsx filled in Excel or Google Sheets (the client import, 17.12.2026): rows of cell text, an empty
// cell as "". Text sits in sharedStrings or inline; a number comes as plain digits even when Excel wrote 7.70E10
export function readXlsx(buf: Buffer): string[][] {
  const files = unzip(buf);
  const xml = (name: string) => files.get(name) ?? "";
  const rid = attr(/<sheet\b[^>]*>/.exec(xml("xl/workbook.xml"))?.[0] ?? "", "r:id");
  const rel = xml("xl/_rels/workbook.xml.rels").match(/<Relationship\b[^>]*>/g)?.find((t) => attr(t, "Id") === rid);
  const target = rel ? attr(rel, "Target") : "worksheets/sheet1.xml";
  const strings = [...xml("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const sheet = xml(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  return [...sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)].map(([, row = ""]) => {
    const out: string[] = [];
    for (const [, attrs, inner = ""] of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /^[A-Z]+/.exec(attr(attrs, "r"))?.[0];
      const at = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : out.length;
      const t = attr(attrs, "t");
      const v = unesc(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "");
      out[at] = t === "s" ? (strings[+v] ?? "") : t === "inlineStr" ? textOf(inner) : (t === "" || t === "n") && v ? String(Number(v)) : v;
    }
    return Array.from(out, (x) => x ?? "");
  });
}

const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unesc = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, n) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : (ENTITIES[n] ?? m)));
// a cell's text: its <t> runs, without the phonetic hints (<rPh>) Excel keeps for East Asian text
const textOf = (x: string) => unesc([...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));

// The files of a zip by name, read through its central directory (stored or deflated, as Excel and Google write them)
export function unzip(buf: Buffer) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error("not a zip");
  const files = new Map<string, string>();
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const [method, crc, size, nameLen, extra, comment, at] = [
      buf.readUInt16LE(p + 10),
      buf.readUInt32LE(p + 16),
      buf.readUInt32LE(p + 20),
      buf.readUInt16LE(p + 28),
      buf.readUInt16LE(p + 30),
      buf.readUInt16LE(p + 32),
      buf.readUInt32LE(p + 42),
    ];
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(start, start + size);
    const data = method === 0 ? raw : zlib.inflateRawSync(raw);
    if (zlib.crc32(data) !== crc) throw new Error(`${name}: CRC mismatch`);
    files.set(name, data.toString("utf8"));
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

// A plain zip (deflate, UTF-8 names): local headers with the data, then the central directory
export function zip(files: [string, string][]) {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [file, text] of files) {
    const data = Buffer.from(text, "utf8");
    const packed = zlib.deflateRawSync(data);
    const name = Buffer.from(file, "utf8");
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(33, 12); // 01.01.1980
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt16LE(33, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(dir, name);
    offset += local.length + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
