import { describe, expect, it } from "vitest";
import { unzip } from "@/tests/xlsx";
import { toXlsx } from "./xlsx";

describe("toXlsx (16.12.2026)", () => {
  const cols = [
    { head: "Телефон", width: 18 },
    { head: "Сумма", width: 14, kind: "money" as const },
    { head: "Дата", width: 12, kind: "date" as const },
    { head: "Заметки", width: 40, kind: "wrap" as const },
  ];
  const files = unzip(toXlsx("Клиенты", cols, [["+7 701 000 00 00", 24_000, "2026-12-16", 'Сказала: <скидка> & "быстро"\u0001'], ["+7 702", 0, null, ""]]));

  it("is a workbook Excel reads: the parts, the sheet named, the filter range", () => {
    expect([...files.keys()]).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml"]);
    expect(files.get("xl/workbook.xml")).toContain(`<sheet name="Клиенты"`);
    expect(files.get("xl/workbook.xml")).toContain(`'Клиенты'!$A$1:$D$3`);
  });

  it("a frozen green header with filters, numbers as numbers, dates as Excel days, text escaped", () => {
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain(`<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>`);
    expect(sheet).toContain(`<autoFilter ref="A1:D3"/>`);
    expect(sheet).toContain(`<c r="A1" t="inlineStr" s="1"><is><t>Телефон</t></is></c>`);
    expect(sheet).toContain(`<c r="B2" s="4"><v>24000</v></c>`);
    expect(sheet).toContain(`<c r="C2" s="5"><v>46372</v></c>`); // 16.12.2026
    expect(sheet).toContain(`Сказала: &lt;скидка&gt; &amp; "быстро"</t>`); // the control character dropped
    expect(sheet).toContain(`<row r="3"><c r="A3" t="inlineStr" s="2"><is><t xml:space="preserve">+7 702</t></is></c><c r="B3" s="4"><v>0</v></c><c r="C3" s="5"/><c r="D3" s="6"/></row>`); // empty cells keep the row's line
    expect(files.get("xl/styles.xml")).toContain(`formatCode="#,##0 &quot;₸&quot;"`);
  });
});
