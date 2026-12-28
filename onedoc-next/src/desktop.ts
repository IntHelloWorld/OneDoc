import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { documentSchema } from "./model";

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
