// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const mockAgentEngine = vi.hoisted(() => ({
  bindAgentStoreLifecycle: vi.fn(),
  initPiSidecar: vi.fn(async () => {}),
  refreshPiProviders: vi.fn(async () => {}),
  syncPiProviderConfig: vi.fn(async () => {}),
  testPiProviderConnection: vi.fn(async () => ({
    ok: true,
    message: "连接正常 · 138ms",
  })),
  startPiLogin: vi.fn(async () => {}),
  cancelPiLogin: vi.fn(async () => {}),
  respondPiLoginPrompt: vi.fn(async () => {}),
  logoutPiProvider: vi.fn(async () => {}),
  setPiProviderApiKey: vi.fn(async () => {}),
  clearPiProviderApiKey: vi.fn(async () => ({ cleared: true })),
}));

const mockRuntime = vi.hoisted(() => ({
  isTauriRuntime: vi.fn(() => true),
}));

vi.mock("../../../lib/agent", () => mockAgentEngine);
vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: mockRuntime.isTauriRuntime,
  };
});

import { useAppStore } from "../../../store/useAppStore";
import type { ProviderCatalogItem } from "../../../types/agent";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { SettingsModal } from "../SettingsModal";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeCatalog(): ProviderCatalogItem[] {
  return [
    {
      id: "anthropic",
      name: "Anthropic",
      hasOAuth: true,
      oauthName: "Claude Pro/Max",
      oauthAuthenticated: true,
      hasApiKey: true,
      apiKeyAuthenticated: false,
      hasStoredApiKey: false,
      hasStoredConfig: false,
      oauthModels: [
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          api: "anthropic-messages",
          reasoning: true,
          contextWindow: 200000,
          maxTokens: 16384,
        },
      ],
      apiKeyModels: [
        {
          id: "claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          api: "anthropic-messages",
          reasoning: true,
          contextWindow: 200000,
          maxTokens: 16384,
        },
      ],
    },
    {
      id: "openai-codex",
      name: "OpenAI Codex",
      hasOAuth: true,
      oauthName: "ChatGPT Plus/Pro",
      oauthAuthenticated: false,
      hasApiKey: false,
      apiKeyAuthenticated: false,
      hasStoredApiKey: false,
      hasStoredConfig: false,
      oauthModels: [
        {
          id: "gpt-5.1-codex",
          name: "GPT-5.1 Codex",
          api: "openai-codex-responses",
          reasoning: true,
          contextWindow: 200000,
          maxTokens: 16384,
        },
      ],
      apiKeyModels: [],
    },
    {
      id: "google",
      name: "Google Gemini",
      hasOAuth: false,
      oauthAuthenticated: false,
      hasApiKey: true,
      apiKeyAuthenticated: true,
      hasStoredApiKey: false,
      hasStoredConfig: false,
      envApiKeySource: "GEMINI_API_KEY",
      oauthModels: [],
      apiKeyModels: [
        {
          id: "gemini-2.5-pro",
          name: "Gemini 2.5 Pro",
          api: "google-generative-ai",
          reasoning: true,
          contextWindow: 1000000,
          maxTokens: 8192,
        },
      ],
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      hasOAuth: false,
      oauthAuthenticated: false,
      hasApiKey: true,
      apiKeyAuthenticated: true,
      hasStoredApiKey: true,
      hasStoredConfig: true,
      oauthModels: [],
      apiKeyModels: [
        {
          id: "deepseek-reasoner",
          name: "DeepSeek Reasoner",
          api: "openai-completions",
          reasoning: true,
          contextWindow: 128000,
          maxTokens: 8192,
        },
      ],
    },
  ];
}

function assertNoBannedUiTokens(html: string) {
  expect(html).not.toMatch(/bg-zinc-900|bg-zinc-950|bg-black|accent-zinc-900/);
  expect(html).not.toMatch(/indigo|violet|purple|teal/i);
  expect(html).not.toMatch(/lucide-sparkles/i);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRuntime.isTauriRuntime.mockReturnValue(true);
  resetModalStackForTests();
  useAppStore.setState(INITIAL_STORE_STATE, true);
});

afterEach(() => {
  cleanup();
  resetModalStackForTests();
});

describe("SettingsModal Porcelain Azure v2 UI (E06-T04)", () => {
  it("renders OneDocAiPrismIcon nav rail, pinned connection-test card, truthful security note, Cobalt CTA, and 3-channel navigation", async () => {
    useAppStore.setState({
      settingsOpen: true,
      providerCatalog: makeCatalog(),
      authFilePath: "C:\\Users\\Q\\.pi\\agent\\auth.json",
      providerConfig: {
        mode: "oauth",
        id: "anthropic",
        name: "Claude Pro/Max",
        api: "anthropic-messages",
        baseUrl: "",
        apiKey: "",
        model: "claude-sonnet-4-5",
        temperature: 0.4,
        thinkingLevel: "off",
      },
    });

    const { container } = render(<SettingsModal />);

    // ModalDialog panel must use full + max-w-[940px]! (never clamped by default md/max-w-md)
    const dialog = screen.getByRole("dialog");
    const panel = dialog.firstElementChild as HTMLElement;
    expect(panel.className).toContain("max-w-[940px]!");
    expect(panel.className).not.toContain("max-w-md");

    // OneDocAiPrismIcon inside soft-blue badge
    const nav = container.querySelector("nav")!;
    expect(nav.className).toContain("bg-[#FAFBFC]");
    expect(nav.innerHTML).toContain("bg-[#EFF6FF]");
    const prismStops = [...nav.querySelectorAll("linearGradient stop")].map(
      (s) => s.getAttribute("stop-color")
    );
    expect(prismStops).toContain("#2563EB");
    expect(prismStops).toContain("#38BDF8");

    // Pinned connection test card works
    fireEvent.click(screen.getByRole("button", { name: "测试当前连接" }));
    await waitFor(() => {
      expect(mockAgentEngine.testPiProviderConnection).toHaveBeenCalledTimes(1);
      expect(screen.getByText("连接正常 · 138ms")).toBeTruthy();
    });

    // Truthful bottom security note without fabricated encryption claims
    expect(container.textContent).toContain("~/.pi/agent/auth.json");
    expect(container.textContent).toContain("环境变量");
    expect(container.textContent).not.toMatch(/加密|AES|RSA/);

    // Luminous Cobalt primary CTA
    const applyBtn = screen.getByRole("button", { name: "保存并启用此通道" });
    expect(applyBtn.className).toContain("onedoc-cobalt-cta");
    assertNoBannedUiTokens(container.innerHTML);

    // 3-channel navigation: OAuth -> API Key -> Custom Endpoint
    fireEvent.click(screen.getByRole("button", { name: /API 配置/ }));
    expect(screen.getByText("API 配置 (内置服务商)")).toBeTruthy();
    assertNoBannedUiTokens(container.innerHTML);

    fireEvent.click(screen.getByRole("button", { name: /私有端点 \/ Ollama/ }));
    expect(screen.getByText("私有端点与协议参数")).toBeTruthy();
    assertNoBannedUiTokens(container.innerHTML);
  });

  it("renders monochrome geometric provider micro-icons, azure selection focus rings, and 4-step segmented thinking controller", async () => {
    useAppStore.setState({
      settingsOpen: true,
      providerCatalog: makeCatalog(),
      providerConfig: {
        mode: "oauth",
        id: "anthropic",
        name: "Claude Pro/Max",
        api: "anthropic-messages",
        baseUrl: "",
        apiKey: "",
        model: "claude-sonnet-4-5",
        temperature: 0.4,
        thinkingLevel: "off",
      },
    });

    const { container } = render(<SettingsModal />);

    // OAuth provider cards have monochrome geometric SVGs and azure selection ring
    const anthropicCard = screen
      .getByText("anthropic")
      .closest("div[class*='rounded-xl']") as HTMLElement;
    expect(anthropicCard.className).toContain("border-[#2563EB]");
    expect(anthropicCard.className).toContain("ring-[#2563EB]/15");
    expect(anthropicCard.querySelector("svg")?.getAttribute("stroke")).toBe(
      "#2563EB"
    );

    const codexCard = screen
      .getByText("openai-codex")
      .closest("div[class*='rounded-xl']") as HTMLElement;
    expect(codexCard.querySelector("svg")?.getAttribute("stroke")).toBe(
      "#64748B"
    );
    fireEvent.click(codexCard);
    expect(codexCard.className).toContain("border-[#2563EB]");

    // Switch back to authenticated anthropic and test 4-step segmented thinking depth controller
    fireEvent.click(anthropicCard);
    const thinkingGroup = screen.getByRole("radiogroup", {
      name: "推理思考深度",
    });
    const steps = [...thinkingGroup.querySelectorAll('[role="radio"]')];
    expect(steps.map((el) => el.textContent)).toEqual(["关闭", "低", "中", "高"]);
    expect(steps[0].getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: "高" }));
    expect(
      screen.getByRole("radio", { name: "高" }).getAttribute("aria-checked")
    ).toBe("true");

    // Saving applies selected thinkingLevel ("high")
    fireEvent.click(screen.getByRole("button", { name: "保存并启用此通道" }));
    await waitFor(() => {
      expect(mockAgentEngine.syncPiProviderConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "oauth",
          id: "anthropic",
          thinkingLevel: "high",
        })
      );
    });

    // Switch to API Key tab: verify geometric micro-icons, azure ring, and password eye toggle
    fireEvent.click(screen.getByRole("button", { name: /API 配置/ }));
    const googleCard = screen.getByRole("button", {
      name: /Google Gemini/,
    }) as HTMLButtonElement;
    fireEvent.click(googleCard);
    expect(googleCard.className).toContain("border-[#2563EB]");
    expect(googleCard.querySelector("svg")?.getAttribute("stroke")).toBe(
      "#2563EB"
    );

    const keyToggle = screen.getByRole("button", { name: "切换密钥可见性" });
    const keyInput = container.querySelector(
      'input[placeholder*="API Key"]'
    ) as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    fireEvent.click(keyToggle);
    expect(keyInput.type).toBe("text");
  });
});
