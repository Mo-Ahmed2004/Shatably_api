# Backend Logging with Pino

This guide introduces application logging and shows how to use Pino in this backend's controller-service-repository structure and Express app. The backend uses ES modules, Express 5, and `pino` (see `backend/package.json`).

## 1. What logging is and why it matters

Logging is the practice of recording useful events while an application runs. Logs help developers understand what the application did, diagnose failures, investigate unexpected behavior, and observe production services without reproducing every issue locally.

Good application logs are **structured**: record fields such as an event name, request ID, user ID, or error alongside a short message. Pino emits newline-delimited JSON by default, which log collectors can parse and search. Use the log level that matches the event:

- `debug`: details useful during development or diagnosis.
- `info`: normal milestones, such as the server starting or an operation completing.
- `warn`: an unexpected or recoverable condition.
- `error`: an operation failed and needs investigation.

Prefer logging meaningful events over logging every value or every function call. Never write passwords, access tokens, session cookies, or other secrets to logs. Pino supports redacting configured object paths; redaction is a safeguard, not a reason to log sensitive data in the first place.

## 2. Using Pino in the MVC-style backend structure

Keep logger setup in one shared module so every layer uses the same configuration. In this repository, `src/utils/` is the existing home for shared utilities, so a logger module can live at `backend/src/utils/logger.js`:

```js
// src/utils/logger.js
import pino from 'pino';

const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  redact: {
    paths: ['req.headers.authorization', 'password', 'token'],
    censor: '[Redacted]',
  },
});

export default logger;
```

Pino's documented `pino()` API creates a logger, and its `redact` option replaces configured paths before output. Set `LOG_LEVEL` in the process environment to adjust how much is logged; for example, `LOG_LEVEL=debug` enables debug messages. Keep the level configuration in the environment rather than changing source code for each deployment.

Use a child logger to attach stable context to messages from a module. Pino's child logger example uses `logger.child({ a: 'property' })`; the child adds those bindings to its log records:

```js
// src/services/exampleService.js
import rootLogger from '../utils/logger.js';

const logger = rootLogger.child({
  layer: 'service',
  module: 'exampleService',
});

export async function runExample(input) {
  logger.debug({ inputId: input.id }, 'Starting example operation');
  // Perform service work here.
}
```

In the MVC-style flow described in the [backend architecture guide](./backend_architecture_documentation.md), keep log messages close to the event they describe:

- **Routes and middleware:** log request-level context and decisions at the HTTP boundary.
- **Controllers:** log useful HTTP/application events, but keep business rules out of controllers.
- **Services:** log business-operation milestones or failures; avoid logging entire request objects.
- **Repositories:** log database-operation failures when repository context helps diagnose them. Avoid noisy logs for every successful query unless there is a clear operational need.

For request-specific correlation, pass a request-scoped logger from the controller to a service rather than importing the Express request object into the service. The Express example below shows `req.log` and how to pass it along. This keeps services independent of HTTP while allowing one request ID to connect related log records.

## 3. Using Pino with Express

The core `pino` package writes application logs. For automatic HTTP request and response logs in Express, Pino's companion package is [`pino-http`](https://github.com/pinojs/pino-http). Install it from the backend directory:

```sh
npm install pino-http
```

Create the Express middleware with the shared logger and mount it before the routes so it can create a request-scoped logger for each request. This follows the Pino `pino-http` documentation's Express middleware example (`app.use(logger())`) and its option for reusing a Pino logger instance:

```js
// src/app.js
import express from 'express';
import pinoHttp from 'pino-http';
import logger from './utils/logger.js';
import exampleRouter from './routes/exampleRouter.js';

const app = express();

app.use(pinoHttp({ logger }));
app.use(express.json());
app.use('/api', exampleRouter);

export default app;
```

Inside a route handler or controller, use `req.log` for messages associated with that request. `pino-http` documents this request logger and logs the completed HTTP request automatically:

```js
// In a controller
import { getExample } from '../services/exampleService.js';

export async function getExampleController(req, res) {
  req.log.info({ exampleId: req.params.id }, 'Fetching example');

  const example = await getExample(req.params.id, { logger: req.log });
  res.json({ data: example });
}
```

```js
// In a service: accept a logger, not the Express request/response objects
export async function getExample(id, { logger }) {
  logger.debug({ exampleId: id }, 'Loading example');
  // Call the repository and return the result.
}
```

Express 5 forwards rejected promises from async route handlers to error middleware. The app's error-handling middleware can log the error once, with request context, then send the appropriate response. Avoid logging the same error at every layer; choose the layer that can handle or report it meaningfully. See the [Express error-handling guide](./express_error_handling_guide.md) for this backend's error flow.

### Pino references

- [Pino README: usage, child loggers, and framework guides](https://github.com/pinojs/pino#usage)
- [Pino redaction documentation](https://github.com/pinojs/pino/blob/main/docs/redaction.md)
- [pino-http README: Express middleware and request loggers](https://github.com/pinojs/pino-http#use-as-express-middleware)
- [Backend architecture guide](./backend_architecture_documentation.md)
- [Express error-handling guide](./express_error_handling_guide.md)
