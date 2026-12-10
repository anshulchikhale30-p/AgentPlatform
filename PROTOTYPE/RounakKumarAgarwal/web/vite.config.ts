// Builds the React app into web/dist. In `npm run web:dev`, API and chat calls are
// forwarded to the local servers so everything stays on one origin.
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 8080,
    proxy: { "/api": "http://localhost:3001", "/eve/v1/web": "http://localhost:3000" },
  },
});
