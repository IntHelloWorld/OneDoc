import { describe, expect, it } from "vitest";
import {
  KNOWN_CYCLES,
  KNOWN_DAG_VIOLATIONS,
  analyzeModules,
  checkWorkspaceCycles,
  detectLocalStorageAccess,
  extractImports,
  findCycles,
} from "../../scripts/check-cycles.mjs";

describe("scripts/check-cycles.mjs", () => {
  it("extracts static, multiline, type-only, re-export, side-effect, and dynamic imports accurately", () => {
    const source = `
      // import fake from "./commented";
      /* export { nope } from "./block-comment"; */
      const trap = "; import x from './string-trap'";
      const tmpl = \`
        import y from "./template-trap";
      \`;
      const regex = /['"]/;
      import "./side-effect";
      import defaultOnly from "./default";
      import type { TypeA } from "./type-only";
      import {
        type InlineTypeA,
        type InlineTypeB,
      } from "./inline-type-only";
      import DefaultWithType, { type Extra } from "./mixed-default-and-type";
      export {
        foo,
        bar as baz,
      } from "./reexport-runtime";
      export type { OnlyType } from "./reexport-type";
      export * from "./star-export";
      async function load() {
        return import("./dynamic-mod");
      }
      const obj = { import: (s: string) => s };
      obj.import("./not-a-dynamic-import");
    `;

    expect(extractImports(source)).toEqual([
      { specifier: "./default", typeOnly: false },
      { specifier: "./dynamic-mod", typeOnly: false },
      { specifier: "./inline-type-only", typeOnly: true },
      { specifier: "./mixed-default-and-type", typeOnly: false },
      { specifier: "./reexport-runtime", typeOnly: false },
      { specifier: "./reexport-type", typeOnly: true },
      { specifier: "./side-effect", typeOnly: false },
      { specifier: "./star-export", typeOnly: false },
      { specifier: "./type-only", typeOnly: true },
    ]);
  });

  it("handles JSX closing tags and apostrophes in .tsx without corrupting imports", () => {
    const source = `
      import React from "react";
      import { helper } from "./helper";
      export function Demo() {
        return <div>Don't break / regex</div>;
      }
      export async function loadLater() {
        return import("./lazy");
      }
    `;
    expect(extractImports(source, { isTsx: true })).toEqual([
      { specifier: "./helper", typeOnly: false },
      { specifier: "./lazy", typeOnly: false },
      { specifier: "react", typeOnly: false },
    ]);
  });

  it("does not cross statement boundaries for export type declarations before re-exports", () => {
    const source = `
      export type Foo = number
      export { bar } from "./bar"
      import "./setup"
      import type { Baz } from "./baz"
    `;
    expect(extractImports(source)).toEqual([
      { specifier: "./bar", typeOnly: false },
      { specifier: "./baz", typeOnly: true },
      { specifier: "./setup", typeOnly: false },
    ]);
  });

  it("separates type queries from runtime imports and merges repeated edges", () => {
    const source = `
      type A = typeof import("./types").A;
      import type Alias = require("./alias");
      import{type X}from"./both";
      export{type Y}from"./named";
      export type * as Shapes from "./shapes";
      const load = () => import(("./both" as const), { with: {} });
      const other = () => import(\`./\${name}\`);
    `;
    expect(extractImports(source)).toEqual([
      { specifier: "./alias", typeOnly: true },
      { specifier: "./both", typeOnly: false },
      { specifier: "./named", typeOnly: true },
      { specifier: "./shapes", typeOnly: true },
      { specifier: "./types", typeOnly: true },
    ]);
  });

  it("keeps type queries out of runtime cycles while enforcing import boundaries", () => {
    const result = analyzeModules([
      { rel: "src/components/preview/Block.tsx", source: 'type A = import("../canvas/Canvas").A;' },
      { rel: "src/components/canvas/Canvas.tsx", source: 'import "./../preview/Block";' },
    ]);
    expect(result.cycles).toEqual([]);
    expect(result.dagViolations).toContain(
      "no-cross-feature: src/components/preview/Block.tsx -> src/components/canvas/Canvas.tsx"
    );
  });

  it("detects real localStorage access while ignoring comments and strings", () => {
    expect(detectLocalStorageAccess(`// localStorage.getItem("k")`)).toBe(false);
    expect(detectLocalStorageAccess(`const k = "localStorage";`)).toBe(false);
    expect(detectLocalStorageAccess(`const r = /localStorage/;`)).toBe(false);
    expect(detectLocalStorageAccess(`localStorage.getItem("k");`)).toBe(true);
    expect(detectLocalStorageAccess(`window.localStorage.setItem("a", "b");`)).toBe(true);
    expect(detectLocalStorageAccess(`const x = \`\${localStorage.length}\`;`)).toBe(true);
  });

  it("finds unique canonical elementary cycles including self-loops and 3-cycles", () => {
    const adj = new Map<string, string[]>([
      ["a", ["b"]],
      ["b", ["c"]],
      ["c", ["a"]],
      ["self", ["self"]],
      ["acyclic", ["a"]],
    ]);
    expect(findCycles(adj)).toEqual(["a -> b -> c -> a", "self -> self"]);
  });

  it("enforces all DAG boundaries and ratchet semantics", () => {
    const res = analyzeModules(
      [
        {
          rel: "src/store/useAppStore.ts",
          source: `
            import { run } from "../lib/agent";
            import { Modal } from "../components/Modal";
            export const store = { run, Modal };
          `,
        },
        {
          rel: "src/lib/agent/index.ts",
          source: `
            import { store } from "../../store/useAppStore";
            export const run = () => store;
          `,
        },
        {
          rel: "src/components/Modal.tsx",
          source: `export const Modal = () => null;`,
        },
        {
          rel: "src/lib/pureAlgo.ts",
          source: `
            import { store } from "../store/useAppStore";
            import { invoke } from "./tauri";
            export const x = () => [store, invoke, localStorage.getItem("k")];
          `,
        },
        {
          rel: "src/lib/tauri/index.ts",
          source: `export const invoke = () => null;`,
        },
        {
          rel: "src/components/common/Button.tsx",
          source: `
            import { store } from "../../store/useAppStore";
            import { Modal } from "../Modal";
            export const Button = () => [store, Modal];
          `,
        },
        {
          rel: "src/types/bad.ts",
          source: `import { x } from "../lib/pureAlgo"; export type X = typeof x;`,
        },
      ],
      {
        knownCycles: KNOWN_CYCLES,
        knownDagViolations: KNOWN_DAG_VIOLATIONS,
      }
    );

    expect(res.ok).toBe(false);
    expect(res.unexpectedCycles).toEqual([
      "src/lib/agent/index.ts -> src/store/useAppStore.ts -> src/lib/agent/index.ts",
    ]);
    expect(res.unexpectedDagViolations).toEqual([
      "common-no-feature-components: src/components/common/Button.tsx -> src/components/Modal.tsx",
      "common-no-store: src/components/common/Button.tsx -> src/store/useAppStore.ts",
      "pure-lib-no-localstorage: src/lib/pureAlgo.ts",
      "pure-lib-no-store: src/lib/pureAlgo.ts -> src/store/useAppStore.ts",
      "pure-lib-no-tauri: src/lib/pureAlgo.ts -> src/lib/tauri/index.ts",
      "store-no-agent: src/store/useAppStore.ts -> src/lib/agent/index.ts",
      "store-no-components: src/store/useAppStore.ts -> src/components/Modal.tsx",
      "types-no-upward: src/types/bad.ts -> src/lib/pureAlgo.ts",
    ]);
  });

  it("allows local components, common primitives and the declared preview entrypoints", () => {
    const result = analyzeModules([
      {
        rel: "src/components/canvas/DocumentCanvas.tsx",
        source: `
          import "./nested/useSplit";
          import "../common/Button";
          import "../preview/PagedPreview";
          import "../docx/DocxPreviewPane";
          import "../docx/PdfPreviewPane";
          import "../docx/RenderEngineSelector";
          import "../docx/useDocxViewport";
          import type { PdfJsSurfaceHandle } from "../pdf/PdfJsSurface";
        `,
      },
      {
        rel: "src/components/docx/DocxPreviewPane.tsx",
        source: 'import { PdfJsSurface } from "../pdf/PdfJsSurface";',
      },
      {
        rel: "src/components/style-studio/nested/Preview.tsx",
        source: 'const surface = import("../../pdf/PdfJsSurface");',
      },
      ...[
        "canvas/nested/useSplit.ts", "common/Button.tsx", "preview/PagedPreview.tsx",
        "docx/PdfPreviewPane.tsx", "docx/RenderEngineSelector.tsx",
        "docx/useDocxViewport.ts", "pdf/PdfJsSurface.tsx",
      ].map((file) => ({ rel: `src/components/${file}`, source: "" })),
    ]);
    expect(result.dagViolations).toEqual([]);
  });

  it.each([
    ["agent", 'import "../sidebar/Tree";', "sidebar/Tree.tsx"],
    ["canvas", 'import "../preview/BlockCard";', "preview/BlockCard.tsx"],
    ["canvas", 'export * from "../docx/private";', "docx/private/index.ts"],
    ["canvas", 'import{X}from"../docx/Internal";', "docx/Internal.tsx"],
    ["canvas", 'export*from "../docx/Internal";', "docx/Internal.tsx"],
    ["canvas", 'import(`../docx/Internal`);', "docx/Internal.tsx"],
    ["canvas", 'import("../docx/Internal", {with:{}});', "docx/Internal.tsx"],
    ["canvas", 'import "../docx/Internal.view";', "docx/Internal.view.tsx"],
    ["canvas", 'import "../docx/Internal.view.jsx";', "docx/Internal.view.tsx"],
    ["canvas", 'import "../docx/private/";', "docx/private/index.ts"],
    ["style-studio", 'import type { State } from "../pdf/pdfSurfaceHelpers";', "pdf/pdfSurfaceHelpers.ts"],
    ["docx", 'export type { Options } from "../pdf/internal";', "pdf/internal.ts"],
    ["preview", 'const load = () => import("../pdf/PdfJsSurface");', "pdf/PdfJsSurface.tsx"],
    ["pdf", 'import "../canvas/DocumentCanvas";', "canvas/DocumentCanvas.tsx"],
    ["settings", 'import "src/components/docx/PdfPreviewPane";', "docx/PdfPreviewPane.tsx"],
    ["sidebar", 'import "/src/components/agent/AgentPanel.tsx";', "agent/AgentPanel.tsx"],
  ])("rejects imports from %s to undeclared entrypoints via %s", (feature, source, target) => {
    const from = `src/components/${feature}/Entry.tsx`;
    const to = `src/components/${target}`;
    const result = analyzeModules([{ rel: from, source }, { rel: to, source: "" }]);
    expect(result.unexpectedDagViolations).toEqual([`no-cross-feature: ${from} -> ${to}`]);
    expect(result.ok).toBe(false);
  });

  it("keeps PDF internals private even when the app root composes feature panes", () => {
    const result = analyzeModules([
      {
        rel: "src/App.tsx",
        source: `
          import "./components/canvas/DocumentCanvas";
          import "./components/pdf/pdfSurfaceHelpers";
        `,
      },
      { rel: "src/components/canvas/DocumentCanvas.tsx", source: "" },
      { rel: "src/components/pdf/pdfSurfaceHelpers.ts", source: "" },
    ]);
    expect(result.unexpectedDagViolations).toEqual([
      "no-cross-feature: src/App.tsx -> src/components/pdf/pdfSurfaceHelpers.ts",
    ]);
  });

  it("passes cleanly on the real workspace src/ tree with zero cycles and zero DAG violations", () => {
    expect(KNOWN_CYCLES).toEqual([]);
    expect(KNOWN_DAG_VIOLATIONS).toEqual([]);
    const result = checkWorkspaceCycles();
    expect(result.ok).toBe(true);
    expect(result.cycles).toEqual([]);
    expect(result.dagViolations).toEqual([]);
    expect(result.unexpectedCycles).toEqual([]);
    expect(result.unexpectedDagViolations).toEqual([]);
    expect(result.fileCount).toBeGreaterThanOrEqual(40);
  });
});
