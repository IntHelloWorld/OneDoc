import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { documentSchema, templateSchema, type Document, type Template } from "./model";

const workspaceSchema = z.strictObject({
  paths: z.strictObject({
    documents: z.string().min(1),
    templates: z.string().min(1),
    recovery: z.string().min(1),
  }),
  document: documentSchema,
  sample: documentSchema,
});

const storedTemplate = z.strictObject({
  template: templateSchema.refine(t => /^tpl_[a-f0-9]{32}$/.test(t.id)),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
const catalog = z.strictObject({
  entries: z.array(storedTemplate),
  issues: z.array(z.string().min(1)),
}).refine(({ entries }) => new Set(entries.map(e => e.template.id)).size === entries.length);

export type StoredTemplate = z.infer<typeof storedTemplate>;
export type TemplateCatalog = z.infer<typeof catalog>;
export type Workspace = z.infer<typeof workspaceSchema> & { catalog: TemplateCatalog };

export async function listTemplates(): Promise<TemplateCatalog> {
  const result = catalog.safeParse(await invoke<unknown>("list_templates"));
  if (!result.success) throw new Error("模板列表格式不兼容，请检查应用版本。");
  return result.data;
}

export async function saveTemplate(template: Template, expectedRevision?: string): Promise<StoredTemplate> {
  const templateJson = JSON.stringify(templateSchema.parse(template));
  const reply = await invoke<unknown>("save_template", {
    templateJson, ...(expectedRevision === undefined ? {} : { expectedRevision }),
  });
  const result = storedTemplate.safeParse(reply);
  if (!result.success || JSON.stringify(result.data.template) !== templateJson) {
    throw new Error("保存结果与模板不一致，请重新读取模板库。");
  }
  return result.data;
}

export async function openWorkspace(): Promise<Workspace> {
  const response = workspaceSchema.safeParse(await invoke<unknown>("open_workspace"));
  if (!response.success) throw new Error("桌面数据格式不兼容，请检查应用版本。");
  return { ...response.data, catalog: await listTemplates() };
}

const printSchema = z.strictObject({
  docx: z.base64().startsWith("UEsDB"),
  pdf: z.base64().startsWith("JVBERi0"),
  missingFonts: z.array(z.string().min(1)),
});

export type WordPrint = z.infer<typeof printSchema>;

export async function renderWord(document: Document): Promise<WordPrint> {
  const documentJson = JSON.stringify(documentSchema.parse(document));
  const reply = await invoke<unknown>("render_word", { documentJson });
  const result = printSchema.safeParse(reply);
  if (!result.success) throw new Error("Word 返回的预览文件不完整，请重试。");
  return result.data;
}
