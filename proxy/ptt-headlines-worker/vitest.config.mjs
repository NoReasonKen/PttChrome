import { defineConfig } from "vitest/config";

// 必要：沒有這個檔，vitest 會往上找到主專案的 vitest.config.mjs（理由同 proxy/imgur-worker）。
export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["test/**/*.test.js"],
    environment: "node",
  },
});
