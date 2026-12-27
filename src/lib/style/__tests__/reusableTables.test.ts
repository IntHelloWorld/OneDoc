import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import type { TableLayout } from "../../../types/layouts";
import { blocksToOdXml, odXmlToBlocks } from "../../odxml";
import { applyStyleOverrides, diffStyleToOverrides } from "../overrides";
import { captureTableLayout, createStyledTable } from "../reusableTables";
import { resolveTableStyles, validateTableLayouts } from "../tableLayouts";

const profile = BUILTIN_STYLE_PRESETS[0];
const imported: TableLayout = {
  id:"table-1", name:"Original", widthTwips:4000, repeatHeader:true,
  borders:{ top:{ size:8 }, insideH:{ size:4 } },
  rows:[
    { row:0, style:{ cell:{ align:"center",fill:"#223344" } } },
    { row:1, style:{ heightTwips:470,cell:{ paragraphFill:"#CAFEBB" } } },
    { row:2, style:{ cell:{ borders:{ bottom:{size:18} } } } },
  ],
  cells:[{ row:1, col:1, style:{ fill:"#113377",align:"right" } }],
};
const source: Extract<DocBlock,{ type:"table" }> = {
  id:"OLD_CELL", type:"table", grid:{ layoutRef:imported.id, cells:[{ row:2,col:0,colSpan:2 }] },
  caption:"SECRET CAPTION",
  headers:["PRIVATE","B","C"], rows:[["A","PRIVATE VALUE","C"],["Totals","","C"]],
  headerRuns:[[{ text:"PRIVATE",bold:true,typography:{ sizeHalfPt:25 } }],[{ text:"B" }],[{ text:"C" }]],
  rowRuns:[
    [[{ text:"A" }],[{ text:"PRIVATE",color:"#123456",fieldRef:"OLD_FIELD" },{ text:" VALUE" }],[{ text:"C" }]],
    [[{ text:"Totals" }],[],[{ text:"C" }]],
  ],
};
const fresh = { headers:["One","Two","Three","Four"], rows:[
  ["**A**","2","3","X"],["D","5","6","Y"],["G","8","9","Z"],
], caption:"New caption" };

describe("independent tables from a named style", () => {
  it("retains paragraph inheritance outside captured cell and column overrides", () => {
    const layouts = captureTableLayout(
      { ...source, colAligns: ["left"] }, [{ ...imported, inheritCellAlignment: true }],
      profile.table, "Mixed", "mixed",
    );
    const style = layouts[1];
    expect(style.inheritCellAlignment).toBe(true);
    expect(style.inheritAlignment).toBeUndefined();
    const cells = resolveTableStyles(style, 3, 3);
    expect(cells.cell(0, 0).align).toBe("center");
    expect(cells.cell(1, 0).align).toBe("left");
    expect(cells.cell(1, 1).align).toBe("right");
    expect(cells.cell(1, 2).align).toBeUndefined();
  });

  it("copies only formatting, adapts outer and interior rules, and persists new text and formatting in ODXML", () => {
    const before = structuredClone(source);
    const layouts = captureTableLayout(source,[imported],profile.table,"Flexible","flex");
    expect(source).toEqual(before);
    expect(layouts[0]).toEqual(imported);
    expect(layouts[1].cells).not.toBe(imported.cells);
    expect(JSON.stringify(layouts)).not.toMatch(/OLD_|SECRET|PRIVATE|Totals|fieldRef|colSpan/);
    const next = { ...profile, tableLayouts:layouts };
    const detached = applyStyleOverrides(profile,diffStyleToOverrides(profile,next)).effective;
    const table = createStyledTable(detached.tableLayouts,"flex",fresh,"new");
    const second = createStyledTable(detached.tableLayouts,"flex",fresh,"next");
    expect(table.rows).not.toBe(fresh.rows);
    expect(table.rows[0]).not.toBe(second.rows[0]);
    expect(table.headerRuns?.[0][0]).toEqual({ text:"One",bold:true,typography:{ sizeHalfPt:25 } });
    expect(table.rowRuns?.[1][2]).toEqual([{ text:"6",color:"#123456" }]);
    expect(table.rowRuns?.[2][1]).toEqual([{ text:"8" }]);
    expect(table.grid).toEqual({ layoutRef:"flex" });
    expect(table.caption).toBe("New caption");
    const styles = resolveTableStyles(layouts[1],4,4);
    expect(styles.cell(0,3)).toMatchObject({ fill:"#223344",align:"center" });
    expect(styles.cell(2,2)).toMatchObject({ fill:"#113377",align:"right",paragraphFill:"#CAFEBB" });
    expect(styles.cell(3,2).borders?.bottom?.size).toBe(18);
    expect(styles.cell(2,2).borders?.bottom).toBeUndefined();
    const xml = blocksToOdXml([table]);
    expect(xml).not.toMatch(/OLD_|SECRET|PRIVATE|Totals|od-ref|colspan/);
    expect(odXmlToBlocks(xml).blocks[0]).toMatchObject({
      grid: table.grid, headers: fresh.headers, rows: fresh.rows, caption: fresh.caption,
    });
  });

  it("retains fixed widths and supports more and fewer rows while reporting incompatible dimensions", () => {
    const fixed = { ...imported,columnTwips:[500,2000,1500] };
    const one = captureTableLayout(source,[fixed],profile.table,"Fixed","locked");
    const layouts = captureTableLayout({ ...source,grid:{...source.grid,layoutRef:undefined} },
      one,profile.table,"Preset","base");
    expect(layouts).toHaveLength(3);
    expect(() => createStyledTable(layouts,"locked",fresh,"x")).toThrow(/固定列宽.*3 列/);
    expect(() => createStyledTable(layouts,imported.id,fresh,"x")).toThrow(/重新选择/);
    expect(() => captureTableLayout(source,one,profile.table,"Fixed","y")).toThrow(/同名/);
    const small = { headers:["A","B","C"],rows:[["11","22","33"]] };
    const next = createStyledTable(layouts,"locked",small,"x");
    expect(next.rows).toEqual(small.rows);
    expect(next.caption).toBeUndefined();
    expect(layouts[1].columnTwips).toEqual([500,2000,1500]);
    expect(createStyledTable(layouts,"base",fresh,"y").rows).toEqual(fresh.rows);
  });

  it("rejects untrusted content and formatting, missing rows and ragged matrices before constructing a table", () => {
    const reuse = { columns:3,bodyRows:2 };
    const layouts = [{ ...imported,reuse }];
    for (const extra of [
      { text:"SECRET" }, { id:"old" }, { fieldRef:"old" }, { src:"assets/secret" },
      { typography:{ text:"SECRET" } }, { color:"abc" }, { col:3 }, { row:3 }, { bold:null },
    ]) {
      const runs = [{ row:0,col:1,bold:true,...extra }];
      expect(validateTableLayouts([{ ...imported,reuse:{...reuse,runs} }])).toBeTruthy();
    }
    for (const bad of [
      { rows:[] }, { rows:[["one"]] }, { headers:Array(65).fill("x") }, { headers:["x"],rows:[["\ufffc"]] },
      { caption:"invalid\ncaption" }, { assets:[] }, { grid:{ layoutRef:"secret" } }, { fieldRef:"old" },
    ]) {
      expect(() => createStyledTable(layouts,imported.id,{...fresh,...bad},"x")).toThrow();
    }
  });
});
