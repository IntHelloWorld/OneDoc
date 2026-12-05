// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadRenderEnginePreference,
  parseRenderEnginePreference,
  persistRenderEnginePreference,
  STORAGE_RENDER_ENGINE_KEY,
} from "../renderPreference";

describe("renderPreference storage helpers", () => {
  beforeEach(() => {
    localStorage.removeItem(STORAGE_RENDER_ENGINE_KEY);
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_RENDER_ENGINE_KEY);
  });

  it("parses valid render engine preferences and falls back to auto on invalid input", () => {
    expect(parseRenderEnginePreference("auto")).toBe("auto");
    expect(parseRenderEnginePreference("word")).toBe("word");
    expect(parseRenderEnginePreference("wps")).toBe("wps");
    expect(parseRenderEnginePreference("libreOffice")).toBe("libreOffice");

    expect(parseRenderEnginePreference(null)).toBe("auto");
    expect(parseRenderEnginePreference("")).toBe("auto");
    expect(parseRenderEnginePreference("libreoffice")).toBe("auto");
    expect(parseRenderEnginePreference("invalid")).toBe("auto");
  });

  it("persists and reloads render engine preference from localStorage", () => {
    expect(loadRenderEnginePreference()).toBe("auto");

    persistRenderEnginePreference("wps");
    expect(localStorage.getItem(STORAGE_RENDER_ENGINE_KEY)).toBe("wps");
    expect(loadRenderEnginePreference()).toBe("wps");

    persistRenderEnginePreference("libreOffice");
    expect(loadRenderEnginePreference()).toBe("libreOffice");

    localStorage.setItem(STORAGE_RENDER_ENGINE_KEY, "corrupt-value");
    expect(loadRenderEnginePreference()).toBe("auto");
  });
});
