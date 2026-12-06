import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    exclude: ["node_modules", "dist", "debug", "screenshots"],
    environment: "node",
    clearMocks: true,
  },
});
