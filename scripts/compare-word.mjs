import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { digest, inspectDocx, readExport, readSource, selectInputs } from "./word-comparison/inputs.mjs";
import { comparePdfs, rasterEnvironment } from "./word-comparison/pdf.mjs";

const worker = fileURLToPath(new URL("./word-comparison/render.ps1", import.meta.url));
const manifest = ".agent-test-resources/word-templates/cases/manifest.json";

export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      all: { type: "boolean" },
      case: { type: "string" },
      "check-inputs": { type: "boolean" },
      compatibility: { type: "boolean" },
      references: { type: "boolean" },
      exports: { type: "string" },
      manifest: { type: "string", default: manifest },
      task: { type: "string", default: "E13-T01" },
    },
  });
  if (Boolean(values.all) === Boolean(values.case)) throw new Error("Select --case ID or --all");
  if ([values["check-inputs"], values.references, values.exports].filter(Boolean).length !== 1) {
    throw new Error("Select --check-inputs, --references or --exports DIRECTORY");
  }
  if (values.compatibility && !(values.all && values["check-inputs"])) {
    throw new Error("--compatibility requires --all --check-inputs");
  }
  if (!/^E\d{2}(?:-T\d{2})?$/.test(values.task)) throw new Error("Invalid evidence task ID");
  const mode = values["check-inputs"] ? "inventory" : values.references ? "reference" : "comparison";
  return {
    mode, all: values.all, caseId: values.case, compatibility: values.compatibility,
    manifest: resolve(values.manifest), exports: values.exports, task: values.task,
  };
}

function renderWord(docx, pdf, environmentFile) {
  if (process.platform !== "win32") throw new Error("Microsoft Word requires Windows");
  const shell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const result = spawnSync(shell, [
    "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", worker,
    "-InputFile", docx, "-PdfFile", pdf, "-EnvironmentFile", environmentFile,
  ], { encoding: "utf8", windowsHide: true, timeout: 300_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Word export failed: " + result.stderr.trim());
  const word = JSON.parse(readFileSync(environmentFile, "utf8"));
  if (word.engine !== "Microsoft Word" || word.automationSecurity !== 3 || !word.fileVersion ||
      !word.version || !word.build || !word.printer || !word.fonts?.length ||
      !Object.keys(word.fontFiles).length || !word.options || !word.pdf || !word.fields) {
    throw new Error("Unverified Word environment");
  }
  return word;
}

const runtime = { renderWord, rasterEnvironment, comparePdfs };

function renderCopy(bytes, folder, name, session, tools) {
  const dir = join(folder, name);
  mkdirSync(dir);
  // Use the same basename on each side, including for FILENAME fields.
  const docx = join(dir, "document.docx");
  const pdf = join(dir, "document.pdf");
  writeFileSync(docx, bytes, { flag: "wx" });
  const raster = tools.rasterEnvironment();
  const word = tools.renderWord(docx, pdf, join(dir, "word.json"));
  if (!readFileSync(docx).equals(bytes)) throw new Error("Word modified its disposable input");
  const environment = { word, raster };
  if (!session.environment) session.environment = environment;
  if (!isDeepStrictEqual(session.environment, environment)) {
    throw new Error("Word or rasterizer environment changed during the run");
  }
  return pdf;
}

async function measure(input, options, directory, session, record, tools) {
  const source = readSource(input);
  record.sourceSha256 = input.sha256;
  if (options.mode === "inventory") return "verified";
  await inspectDocx(source.bytes);
  const folder = join(directory, input.id);
  mkdirSync(folder);
  const render = (bytes, name) => renderCopy(bytes, folder, name, session, tools);
  const compare = async (a, b, name) => {
    const result = await tools.comparePdfs(a, b, join(folder, name));
    if (!isDeepStrictEqual(session.environment.raster, tools.rasterEnvironment())) {
      throw new Error("Rasterizer changed during the comparison");
    }
    return result;
  };

  try {
    const first = render(source.bytes, "source");
    const second = render(source.bytes, "repeat");
    record.stability = await compare(first, second, "reference-differences");
    if (record.stability.status !== "match") throw new Error("Unstable reference render");
    if (options.mode === "reference") return "stable";

    const exported = readExport(options.exports, input.id, source.path);
    record.exportSha256 = digest(exported.bytes);
    if (record.exportSha256 === input.sha256) throw new Error("Export is a byte copy of the source");
    await inspectDocx(exported.bytes);
    const final = render(exported.bytes, "export");
    record.comparison = await compare(first, final, "export-differences");
    if (!readFileSync(exported.path).equals(exported.bytes)) throw new Error("Export changed during run");
    return record.comparison.status;
  } finally {
    // A stable render of stale bytes is not evidence for the current inventory.
    readSource(input);
  }
}

export async function runComparison(options, directory, tools = runtime) {
  const report = {
    mode: options.mode, scope: options.all ? "all" : "case",
    startedAt: new Date().toISOString(), status: "blocked", cases: [],
  };
  try {
    const inputs = selectInputs(options.manifest, options);
    for (const input of inputs) {
      const record = { id: input.id, status: "blocked" };
      report.cases.push(record);
      try {
        record.status = await measure(input, options, directory, report, record, tools);
      } catch (error) {
        record.reason = error.message;
      }
    }
    const statuses = report.cases.map(c => c.status);
    if (!statuses.includes("blocked")) {
      report.status = statuses.includes("different") ? "different" : statuses[0];
    }
  } catch (error) {
    report.reason = error.message;
  }
  report.finishedAt = new Date().toISOString();
  writeFileSync(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}

export function exitCode(status) {
  switch (status) {
    case "match":
    case "verified":
    case "stable": return 0;
    case "different": return 1;
    case "blocked": return 2;
    default: throw new Error("Unexpected comparison verdict");
  }
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const date = new Date();
  const localDay = new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const root = resolve(".agent-acceptance", localDay + "-" + options.task);
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "word-"));
  const report = await runComparison(options, directory);
  console.log(JSON.stringify({
    mode: report.mode, scope: report.scope, status: report.status, count: report.cases.length,
    report: relative(process.cwd(), join(directory, "report.json")),
  }));
  process.exitCode = exitCode(report.status);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
