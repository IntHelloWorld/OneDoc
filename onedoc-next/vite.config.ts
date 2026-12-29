import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1520,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/agent-sidecar/dist/**", "**/.agent-acceptance/**"] },
  },
  test: {
    environment: "node",
    include: ["src/**/__tests__/*.test.ts", "src/**/__tests__/*.test.tsx", "tests/contracts/*.test.ts"],
  },
});
