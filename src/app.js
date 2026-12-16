import express from 'express';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import cookieParser from 'cookie-parser';

import logger from './utils/logger.js';
import { AppError } from './utils/customError.js';
import errorHandler from './middlewares/errorHandlingMiddleware.js';
import openApiSpecification from './config/Swagger.js';
import corsMiddleware from './config/cors.js';
import authRouter from './routes/auth.js';
import userRouter from './routes/users.js';
import providerRouter from './routes/providers.js';
import postRouter from './routes/posts.js';
import invitationRouter from './routes/invitations.js';
import applicationRouter from './routes/applications.js';
import contractRouter from './routes/contracts.js';
import paymentRouter from './routes/payments.js';
import reviewRouter from './routes/reviews.js';
import notificationRouter from './routes/notifications.js';
import chatRouter from './routes/chats.js';
import adminRouter from './routes/admin.js';

//Initialise Express
const app = express();

//Global Middlewares
app.use(
  pinoHttp({
    logger,
    customLogLevel(req, res, err) {
      if (res.statusCode >= 500 || err) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
  })
);
app.use(corsMiddleware);
app.use(express.json());
app.use(cookieParser());

//Health Check
app.get(['/', '/health'], (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'shatably-api',
    timestamp: new Date().toISOString(),
  });
});

//Swagger UI & OpenAPI JSON
app.get('/api-docs.json', (req, res) => res.json(openApiSpecification));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpecification));

//Business routes
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/users', userRouter);
app.use('/api/v1/providers', providerRouter);
app.use('/api/v1/posts', postRouter);
app.use('/api/v1/invitations', invitationRouter);
app.use('/api/v1/applications', applicationRouter);
app.use('/api/v1/contracts', contractRouter);
app.use('/api/v1/payments', paymentRouter);
app.use('/api/v1/reviews', reviewRouter);
app.use('/api/v1/notifications', notificationRouter);
app.use('/api/v1/chats', chatRouter);
app.use('/api/v1/admin', adminRouter);


//Catch-All
app.use((req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server!`, 404));
});

//Global Error Handler
app.use(errorHandler);

export default app;
