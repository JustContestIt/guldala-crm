import { describe, expect, it } from "vitest";
import { unzip } from "@/tests/xlsx";
import { readXlsx, toXlsx, zip } from "./xlsx";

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

describe("readXlsx (17.12.2026, the client import)", () => {
  it("reads back what toXlsx wrote, with the «Тип» dropdown in the sheet", () => {
    const buf = toXlsx("Клиенты", [{ head: "Телефон", width: 18 }, { head: "Тип", width: 20, list: ["Новый", "Посредник"] }, { head: "Сумма", width: 10, kind: "money" }], [["+7 701 000 00 00", null, 24_000]]);
    expect(unzip(buf).get("xl/worksheets/sheet1.xml")).toContain(`<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="B2:B5000"><formula1>"Новый,Посредник"</formula1>`);
    expect(readXlsx(buf)).toEqual([["Телефон", "Тип", "Сумма"], ["+7 701 000 00 00", "", "24000"]]);
  });

  it("an Excel-style file: shared strings, a second sheet first in the zip, gaps, self-closing rows, a phone typed as a number", () => {
    const rels = `<Relationships><Relationship Id="rId2" Type="x/worksheet" Target="worksheets/sheet2.xml"/><Relationship Target="/xl/worksheets/sheet1.xml" Id="rId1" Type="x/worksheet"/></Relationships>`;
    const buf = zip([
      ["xl/workbook.xml", `<workbook><sheets><sheet name="Контрагенты" sheetId="1" r:id="rId1"/><sheet name="Лист2" sheetId="2" r:id="rId2"/></sheets></workbook>`],
      ["xl/_rels/workbook.xml.rels", rels],
      ["xl/sharedStrings.xml", `<sst><si><t>ФИО</t></si><si><r><t>Юлия </t></r><r><rPr><b/></rPr><t xml:space="preserve">2010 &amp; Co</t></r></si><si><t>Телефон</t></si></sst>`],
      ["xl/worksheets/sheet2.xml", `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>не тот лист</t></is></c></row></sheetData></worksheet>`],
      [
        "xl/worksheets/sheet1.xml",
        `<worksheet><sheetData><row r="1" spans="1:3"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"/>` +
          `<row r="3"><c r="A3" t="s" s="1"><v>1</v></c><c r="B3" s="2"/><c r="C3"><v>7.7071150155E10</v></c></row></sheetData></worksheet>`,
      ],
    ]);
    expect(readXlsx(buf)).toEqual([["ФИО", "", "Телефон"], [], ["Юлия 2010 & Co", "", "77071150155"]]);
  });
});
