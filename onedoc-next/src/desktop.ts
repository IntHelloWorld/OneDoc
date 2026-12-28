import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { documentSchema, nameSchema, templateSchema, type DocBlock, type Document, type Template } from "./model";

const workspaceSchema = z.strictObject({
  paths: z.strictObject({
    documents: z.string().min(1),
    templates: z.string().min(1),
    recovery: z.string().min(1),
  }),
  document: documentSchema,
  sample: documentSchema,
});

const revision = z.string().regex(/^[a-f0-9]{64}$/);
const storedTemplate = z.strictObject({
  template: templateSchema.refine(t => /^tpl_[a-f0-9]{32}$/.test(t.id)),
  revision,
});
const catalog = z.strictObject({
  entries: z.array(storedTemplate),
  issues: z.array(z.string().min(1)),
}).refine(({ entries }) => new Set(entries.map(e => e.template.id)).size === entries.length);

export type StoredTemplate = z.infer<typeof storedTemplate>;
export type TemplateCatalog = z.infer<typeof catalog>;
const documentId = z.string().regex(/^doc_[a-f0-9]{32}$/);
const summary = z.strictObject({ id: documentId, name: nameSchema, revision });
const documentList = z.strictObject({
  entries: z.array(summary),
  issues: z.array(z.string().min(1)),
}).refine(result => new Set(result.entries.map(item => item.id)).size === result.entries.length);
const opened = z.strictObject({ document: documentSchema, revision });

export type DocumentList = z.infer<typeof documentList>;
export type Workspace = z.infer<typeof workspaceSchema> & {
  catalog: TemplateCatalog;
  documents: DocumentList;
};

export async function listDocuments(): Promise<DocumentList> {
  const result = documentList.safeParse(await invoke<unknown>("list_documents"));
  if (!result.success) throw new Error("文档列表格式异常，请检查应用版本。");
  return result.data;
}

export async function openDocument(id: string) {
  const response = await invoke<unknown>("open_document", { id: documentId.parse(id) });
  const result = opened.safeParse(response);
  if (!result.success || result.data.document.id !== id) throw new Error("文档格式或标识不匹配，未打开文件。");
  return result.data;
}

export async function saveDocument(document: Document, expectedRevision?: string) {
  const documentJson = JSON.stringify(documentSchema.parse(document));
  const response = await invoke<unknown>("save_document", {
    documentJson, ...(expectedRevision === undefined ? {} : { expectedRevision }),
  });
  const result = summary.safeParse(response);
  if (!result.success || result.data.id !== document.id || result.data.name !== document.name) {
    throw new Error("保存确认信息不匹配，请检查文档列表。");
  }
  return result.data;
}

const dimensions = z.strictObject({ width: z.int().positive(), height: z.int().positive() });

export async function readImage(file: File): Promise<Pick<Extract<DocBlock, { type: "image" }>, "mime" | "data">> {
  const mime = file.type;
  if (mime !== "image/png" && mime !== "image/jpeg") throw new Error("请选择 PNG 或 JPEG 图片。");
  if (!file.size || file.size > 8 * 1024 * 1024) throw new Error("图片不能为空或超过 8 MiB。");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取本地图片。"));
    reader.onabort = () => reject(new Error("图片读取已取消。"));
    reader.onload = () => {
      const prefix = "data:" + mime + ";base64,";
      if (typeof reader.result !== "string" || !reader.result.startsWith(prefix)) {
        reject(new Error("图片内容无法识别。"));
      } else resolve(reader.result.slice(prefix.length));
    };
    reader.readAsDataURL(file);
  });
  const checked = dimensions.safeParse(await invoke<unknown>("validate_image", { mime, data }));
  if (!checked.success || checked.data.width * checked.data.height > 16_777_216) {
    throw new Error("图片尺寸异常或超过限制。");
  }
  return { mime, data };
}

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
  return { ...response.data, catalog: await listTemplates(), documents: await listDocuments() };
}

const printSchema = z.strictObject({
  docx: z.base64().startsWith("UEsDB"),
  pdf: z.base64().startsWith("JVBERi0"),
  missingFonts: z.array(z.string().min(1)),
});

export type WordPrint = z.infer<typeof printSchema>;

export async function renderWord(document: Document): Promise<WordPrint> {
  const parsed = documentSchema.safeParse(document);
  if (!parsed.success) throw new Error("文档数据无效，请检查名称、文本和图片大小后重试。");
  const documentJson = JSON.stringify(parsed.data);
  const reply = await invoke<unknown>("render_word", { documentJson });
  const result = printSchema.safeParse(reply);
  if (!result.success) throw new Error("Word 返回的预览文件不完整，请重试。");
  return result.data;
}
