import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { documentSchema, type Document } from "./model";

const workspaceSchema = z.strictObject({
  paths: z.strictObject({
    documents: z.string().min(1),
    templates: z.string().min(1),
    recovery: z.string().min(1),
  }),
  document: documentSchema,
  sample: documentSchema,
});

export type Workspace = z.infer<typeof workspaceSchema>;

export async function openWorkspace(): Promise<Workspace> {
  const response = workspaceSchema.safeParse(await invoke<unknown>("open_workspace"));
  if (!response.success) throw new Error("桌面数据格式不兼容，请检查应用版本。");
  return response.data;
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
