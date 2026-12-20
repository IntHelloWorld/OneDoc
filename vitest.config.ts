import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@onedoc/agent-protocol": fileURLToPath(
        new URL("./agent-sidecar/src/protocol/index.ts", import.meta.url)
      ),
    },
  },
  test: {
    environment: "node",
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "tests/contracts/**/*.test.ts",
      "tests/scripts/**/*.test.ts",
    ],
    setupFiles: ["./tests/setup/memoryStorage.ts"],
  },
});
