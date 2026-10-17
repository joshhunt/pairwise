import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "PORT");
  const target = `http://127.0.0.1:${env.PORT || "8080"}`;
  return {
    plugins: [react()],
    server: {
      proxy: {
        "/api": { target },
        "/healthz": { target },
      },
    },
  };
});
