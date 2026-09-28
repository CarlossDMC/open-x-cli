import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    exclude: ["packages/*/test/**/*.integration.test.ts"],
    coverage: { reporter: ["text", "html"] }
  }
});
