import { matchesGlob } from "node:path";
import { expect, it } from "vitest";
import config from "../../vite.config";

it("keeps acceptance evidence and Rust files out of the frontend watch set", () => {
  const ignored = config.server?.watch?.ignored;
  if (!Array.isArray(ignored)) throw new Error("Expected Vite watch exclusions");
  const excluded = (file: string) =>
    ignored.some((pattern) => typeof pattern === "string" && matchesGlob(file, pattern));

  expect(excluded(".agent-acceptance/run/frames/001.png")).toBe(true);
  expect(excluded("src-tauri/src/lib.rs")).toBe(true);
  expect(excluded("src/main.tsx")).toBe(false);
});
