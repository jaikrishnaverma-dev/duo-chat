import http from 'node:http';
import { config } from './config/env.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { createApp } from './app.js';
import { setupSocketServer } from './socket/index.js';
import { sendPushToMember, sendRingPushToMember } from './services/push.js';

async function main(): Promise<void> {
  await runMigrations();

  let socketManager: ReturnType<typeof setupSocketServer> | null = null;
  const app = createApp({
    roomHooks: {
      onRoomDeleted: (slug) => socketManager?.emitRoomDeleted(slug),
      onPartnerJoined: (slug, partner, systemMessageId) =>
        socketManager?.emitPartnerJoined(slug, partner, systemMessageId),
      onRoomUpdated: (slug, update, systemMessageId) =>
        socketManager?.emitRoomUpdated(slug, update, systemMessageId),
      onMessageForwarded: (params) => socketManager?.emitForwardedMessage(params),
    },
    pushHooks: {
      onMemberUnfocused: (roomId, memberId) =>
        socketManager?.markMemberUnfocused(roomId, memberId),
    },
  });

  const server = http.createServer(app);
  socketManager = setupSocketServer(server, sendPushToMember, sendRingPushToMember);

  server.listen(config.PORT, () => {
    console.log(`[duo] server listening on http://localhost:${config.PORT}`);
  });

  const shutdown = async () => {
    socketManager?.io.close();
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
