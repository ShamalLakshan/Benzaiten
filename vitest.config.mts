import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      obsidian: path.resolve(import.meta.dirname, "tests/mocks/obsidian.ts"),
      "pdfjs-worker-source": path.resolve(
        import.meta.dirname,
        "tests/mocks/pdfWorkerSource.ts"
      ),
    },
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts"],
  },
});
