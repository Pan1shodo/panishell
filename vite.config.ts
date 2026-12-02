import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` serves the UI with hot reload; the API stays on panishell.py
const server = "http://127.0.0.1:8765";
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": server, "/covers": server } },
});
