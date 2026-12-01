import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev: the client runs on :5184 and talks to the server on :3014.
export default defineConfig({
  // Relative asset URLs: the app may be served under a path (venue.example.com/captions/).
  base: "./",
  plugins: [react()],
  server: {
    host: true,
    port: 5184,
    proxy: {
      "/api": "http://localhost:3014",
      "/__bargames": "http://localhost:3014",
      "/socket.io": { target: "http://localhost:3014", ws: true },
    },
  },
});
