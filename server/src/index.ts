import http from 'node:http';
import { config } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { createApp } from './app.js';

async function main(): Promise<void> {
  await runMigrations();

  const app = createApp();
  const server = http.createServer(app);

  server.listen(config.PORT, () => {
    console.log(`[duo] server listening on http://localhost:${config.PORT}`);
  });

  const shutdown = async () => {
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[duo] startup failed:', err);
  process.exit(1);
});
