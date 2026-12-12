import app from './app.js';
import logger from './utils/logger.js';
import { connectDB, disconnectDB } from './config/DBconnection.js';
import { assertStorageConfigured } from './config/storage.js';

// Catch synchronous bugs that escape Express/promises
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — shutting down');
  process.exit(1);
});


//start server
const port = Number(process.env.PORT) || 3000;
assertStorageConfigured();
await connectDB();
const server = app.listen(port, () => logger.info({ port }, 'Server started'));

//shutting down
const shutdown = async (signal) => {
  logger.info({ signal }, 'Shutdown signal received — closing server');
  server.close(async () => {
    await disconnectDB();
    process.exit(0);
  });
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

// Catch unhandled promise rejections outside Express routes
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'Unhandled rejection — shutting down');
  server.close(async () => {
    await disconnectDB();
    process.exit(1);
  });
});
