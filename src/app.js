import express from 'express';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import cookieParser from 'cookie-parser';

import logger from './utils/logger.js';
import { AppError } from './utils/customError.js';
import errorHandler from './middlewares/errorHandlingMiddleware.js';
import openApiSpecification from './config/Swagger.js';
import authRouter from './routes/auth.js';

// ─── Initialise Express ───────────────────────────────────────────────────────
const app = express();

// ─── Global Middleware ────────────────────────────────────────────────────────
app.use(pinoHttp({ logger }));
app.use(express.json());
app.use(cookieParser());

// ─── Swagger UI ───────────────────────────────────────────────────────────────
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpecification));

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/v1/auth', authRouter);


// ─── 404 Catch-All ────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server!`, 404));
});

// ─── Global Error Handler
app.use(errorHandler);

export default app;
