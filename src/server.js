import app from './app.js';
import logger from './utils/logger.js';
import { connectDB, disconnectDB } from './config/DBconnection.js';

const port = process.env.PORT ?? 3000;

await connectDB(); // Connect to DB first
const server = app.listen(port, () => logger.info({ port }, 'Server started'));

//disconnect on CTRL + C
process.on('SIGINT', async () => {
  await disconnectDB();
  server.close(() => process.exit(0));
});