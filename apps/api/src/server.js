import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { runMigrationsAndSeed } from './db/migrate.js';
import { closeConnections } from './db/pool.js';
import { startDemoSimulator, stopDemoSimulator } from './services/simulator.js';
import { attachWebSocketHub } from './ws/hub.js';

async function main() {
  await runMigrationsAndSeed();

  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketHub(server);

  server.listen(env.PORT, () => {
    console.log(`[api] listening on http://localhost:${env.PORT}`);
    startDemoSimulator();
  });

  const shutdown = async () => {
    console.log('[api] shutting down...');
    stopDemoSimulator();
    server.close();
    await closeConnections();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] fatal startup error:', err);
  process.exit(1);
});
