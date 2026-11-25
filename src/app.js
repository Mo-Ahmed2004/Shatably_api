import express from 'express';
import pinoHttp from 'pino-http';

import logger from './utils/logger.js';
import errorHandler from './middlewares/errorHandlingMiddleware.js';

//Intiating express app
const app = express();

//Request life-Cycle begin
app.use(pinoHttp({logger}));
app.use(express.json());
//routes begin

app.all('*', (req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server!`, 404));
});
//routes end
app.use(errorHandler);


export default app;