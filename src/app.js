import express from 'express';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';

import logger from './utils/logger.js';
import errorHandler from './middlewares/errorHandlingMiddleware.js';
import openApiSpecification from './config/Swagger.js';

//Intiating express app
const app = express();

//Request life-Cycle begin
app.use(pinoHttp({logger}));
app.use(express.json());
//this route serves swagger Ui -> loaded by browser
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpecification));
//routes begin

app.all('*', (req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server!`, 404));
});
//routes end
app.use(errorHandler);


export default app;