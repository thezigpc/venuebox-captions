import { createServer } from "node:http";
import { log } from "@bargames/gamekit/server";
import { DEFAULT_NAME } from "@captions/shared";
import { createApp } from "./app.js";
import { makeBarGames } from "./bargames.js";
import { ADMIN_PASSWORD, CLIENT_DIST_PATH, DATA_DIR, GAME_NAME, PORT, TEST_WAV, TRANSCRIBER } from "./config.js";

process.umask(0o077);

const bg = makeBarGames({ defaultName: GAME_NAME || DEFAULT_NAME });
const captions = await createApp({
  dataDir: DATA_DIR,
  bg,
  transcriber: TRANSCRIBER,
  adminPassword: ADMIN_PASSWORD,
  gameName: GAME_NAME,
  clientDist: CLIENT_DIST_PATH,
  testWav: TEST_WAV || undefined,
});

const server = createServer(captions.app);
captions.attach(server);
server.listen(PORT, () => log.info("boot", "listening", { port: PORT, box: bg.connected, engine: TRANSCRIBER.engine, model: TRANSCRIBER.model, testInput: Boolean(TEST_WAV) }));

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info("boot", "shutting down", { signal });
  setTimeout(() => process.exit(0), 8000).unref();
  void captions
    .close()
    .catch(() => undefined)
    .then(() => bg.flush())
    .finally(() => server.close(() => process.exit(0)));
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
