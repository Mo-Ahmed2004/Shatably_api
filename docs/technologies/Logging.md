# Pino Logging in an Express MVC Project

This beginner guide uses an order request to show how Pino works in Express and the project's MVC layers: route, controller, service, repository, and model.

> **Current project state:** `pino` is installed, but `src/app.js` and `src/server.js` are placeholders. `pino-http` is not installed, and the app does not yet create Pino logs. The examples below show the setup to add. The current `.env.example` is empty and the start scripts do not load `.env` automatically.

## 1. Why use a logger?

A logger records important events while the server runs. It helps answer questions like “Did the request arrive?”, “Which order was requested?”, and “Why did the request fail?” Pino writes each event as structured JSON, so both people and log tools can find fields such as an order ID.

For example:

```js
logger.info({ orderId: 'ord-42' }, 'Order loaded');
```

- `logger.info(...)` asks Pino to record an ordinary event.
- `{ orderId: 'ord-42' }` is searchable data attached to the event.
- `'Order loaded'` is the short description a person can read.

By default, the log appears in the terminal where the server runs. A hosting platform can collect the same output. Pino does not write to a file or send the log in the API response unless you configure that separately. Pino's default output is newline-delimited JSON; [Pino's README](https://github.com/pinojs/pino#usage) shows this format.

Log useful events, not every line of code. Never log passwords, tokens, or an entire request body.

## 2. Pino logger defaults

Calling `pino()` creates a logger. With no options, Pino uses the `info` level and writes JSON records to standard output (`stdout`). Create one shared logger so every MVC layer uses the same setup.

```js
// src/utils/logger.js
import pino from 'pino';

const logger = pino();

export default logger;
```

- `import pino from 'pino'` loads the Pino package.
- `pino()` creates the logger with its defaults.
- `export default logger` lets other files import this same logger.

For example, this call:

```js
logger.info({ orderId: 'ord-42' }, 'Order loaded');
```

produces a JSON record similar to:

```json
{"level":30,"time":1764000000000,"orderId":"ord-42","msg":"Order loaded"}
```

`level: 30` means `info`, `time` is when it was logged, `orderId` is the supplied data, and `msg` is the message. The default output can include other fields, too.

## 3. Pino levels: when to choose each one

A level says how important an event is. The logger's configured level is a **minimum threshold**: Pino writes messages at that level and above it. With the default `info` threshold, for example, `debug` messages are skipped. Pino's [API documentation](https://github.com/pinojs/pino/blob/main/docs/api.md#level-string) describes the levels and threshold.

| Level | Use it for | Example |
| --- | --- | --- |
| `fatal` | The process cannot continue safely | Required database is unavailable at startup |
| `error` | An operation failed | An order lookup threw a database error |
| `warn` | Something unexpected but recoverable happened | A request used a fallback value |
| `info` | Normal important events | Server started; order request completed |
| `debug` | Extra detail for troubleshooting | Which repository lookup is running |
| `trace` | Very detailed step-by-step diagnostics | Internal steps in a complex operation |
| `silent` | Turn off all Pino output | Rarely useful outside a controlled case |

Example calls:

```js
logger.info({ orderId }, 'Order requested');
logger.debug({ orderId }, 'Searching orders repository');
logger.error({ err, orderId }, 'Order lookup failed');
```

The first argument is useful data; the second is the message. Use `info` for the request event, `debug` for detail you may enable temporarily, and `error` when something failed.

You can set the threshold in the logger configuration:

```js
const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });
```

`LOG_LEVEL=debug` means “allow debug and more severe messages.” It does **not** create messages by itself; your code still needs to call `logger.debug(...)`, `logger.info(...)`, and so on.

In this project, `.env` is not loaded by the current scripts. For a quick PowerShell run, set the environment variable before starting the server:

```powershell
$env:LOG_LEVEL = 'debug'
npm run dev
```

If you want to use a `.env` file instead, add a loader such as `dotenv` and load it before creating the logger. A `.env` file by itself does not set `process.env` in this project.

## 4. Formatting and pino-pretty (development)

Pino's normal JSON is useful for computers and production log collection. `pino-pretty` makes the same events easier for a person to read in a development terminal. It changes how the logs look; it does not create additional log events.

Install it as a development dependency:

```sh
npm install --save-dev pino-pretty
```

Then configure the shared logger to use it only in development:

```js
// src/utils/logger.js
import pino from 'pino';

const transport = process.env.NODE_ENV === 'development'
  ? { target: 'pino-pretty', options: { colorize: true } }
  : undefined;

const logger = pino({ transport });
export default logger;
```

- The condition checks whether this is a development run.
- In development, Pino uses `pino-pretty` and colors the terminal output.
- Otherwise, Pino keeps writing structured JSON.
- This example replaces the simple logger from section 2; do not create two separate default loggers.

The prettifier must be installed for the development branch to work. Pino recommends keeping pretty output for development and JSON for production; see [pino-pretty's documentation](https://github.com/pinojs/pino-pretty).

## 5. Child loggers: why and when

A child logger is a logger with extra fields that are automatically added to every message it writes. Use one when a group of messages should always identify the same MVC layer or module. This saves you from typing those fields on every call.

```js
// src/services/orderService.js
import rootLogger from '../utils/logger.js';

const serviceLogger = rootLogger.child({
  layer: 'service',
  module: 'orderService',
});

serviceLogger.debug({ orderId: 'ord-42' }, 'Looking up order');
```

- `rootLogger` imports the shared logger.
- `.child({...})` creates a logger that uses the same output and level.
- `layer` and `module` are added automatically to every record written by `serviceLogger`.
- `orderId` is specific to this one lookup, so it belongs on this log call rather than in the child.

Use a child logger for stable context, such as `layer: 'service'`. For request-specific context, use the request logger `req.log` provided by `pino-http`. Pino documents child logger bindings in its [child logger guide](https://github.com/pinojs/pino/blob/main/docs/child-loggers.md).

## 6. Pino through MVC: an order request

This example follows `GET /api/orders/ord-42` through Express. Install the Express adapter from the backend folder first:

```sh
npm install pino-http
```

`pino-http` is separate from `pino`. It logs each completed request and makes `req.log` available to the route/controller. The examples below are tutorial code to add; the current app files are placeholders.

The automatic request record typically includes the HTTP method, URL, response status, and response time. It describes the server-side request; it is not the response body returned to the API caller.

### A. Configure the logger

`src/utils/logger.js` is imported by the app and the MVC modules:

```js
import pino from 'pino';

const logger = pino({ level: process.env.LOG_LEVEL ?? 'info' });

export default logger;
```

This creates one logger. It reads the minimum level from `LOG_LEVEL`, or uses `info` if no value is set.

### B. Attach logging middleware in the Express app

```js
// src/app.js
import express from 'express';
import pinoHttp from 'pino-http';
import logger from './utils/logger.js';
import orderRouter from './routes/orderRouter.js';
import errorHandler from './middlewares/errorHandlingMiddleware.js';

const app = express();

app.use(pinoHttp({ logger }));
app.use(express.json());
app.use('/api/orders', orderRouter);
app.use(errorHandler);

export default app;
```

- `express()` creates the web application.
- `pinoHttp({ logger })` enables automatic request-completion logs and adds `req.log`.
- `express.json()` parses incoming JSON bodies.
- The `/api/orders` line sends matching requests to the order router.
- `app.use(errorHandler)` comes after the routes so it can receive their errors.
- `export default app` allows `server.js` to start this app.

### C. Route: connect the URL to a controller

```js
// src/routes/orderRouter.js
import { Router } from 'express';
import { getOrder } from '../controllers/orderController.js';

const router = Router();
router.get('/:id', getOrder);
export default router;
```

`Router()` creates a group of routes. `/:id` means the URL contains an order ID, such as `/api/orders/ord-42`. Express puts that value in `req.params.id`. The route calls the controller; it does not do the database work itself.

### D. Controller: log the HTTP event and call the service

```js
// src/controllers/orderController.js
import { findOrder } from '../services/orderService.js';

export async function getOrder(req, res) {
  const orderId = req.params.id;
  req.log.info({ orderId }, 'Order requested');

  const order = await findOrder(orderId, { logger: req.log });
  res.status(200).json({ data: order });
}
```

`req.params.id` reads the ID from the URL. `req.log.info(...)` records that this request is looking for that order. Passing `req.log` into the service lets its messages share the request context, without passing the whole Express request into business logic. `res.json(...)` sends the result to the API caller; the log is a separate output and is not the response.

### E. Service: log the business operation and call the repository

```js
// src/services/orderService.js
import { findOrderById } from '../repositories/orderRepository.js';

export async function findOrder(id, { logger }) {
  const serviceLogger = logger.child({ layer: 'service', module: 'orderService' });
  serviceLogger.debug({ orderId: id }, 'Searching for order');

  const order = await findOrderById(id);
  if (!order) {
    const error = new Error('Order not found');
    error.statusCode = 404;
    error.isOperational = true;
    throw error;
  }

  return order;
}
```

The service contains business rules. It creates a child logger so its message is tagged as coming from the service, writes a debug message, and asks the repository for data. If there is no order, it throws a known 404 error. It does not send an HTTP response because that is the controller's job.

### F. Repository: get data from the model

```js
// src/repositories/orderRepository.js
import OrderModel from '../models/orderModel.js';

export function findOrderById(id) {
  return OrderModel.findById(id);
}
```

The repository owns the database query. Replace `OrderModel.findById` with the method used by your actual model or database. If the query fails, its error travels back up to Express error middleware; the repository does not need to log and rethrow the same error.

### G. Error middleware: log failure and send a response

```js
// src/middlewares/errorHandlingMiddleware.js
export default function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  req.log.error({ err }, 'Request failed');

  const statusCode = err.statusCode ?? 500;
  const message = err.isOperational ? err.message : 'Something went wrong';

  res.status(statusCode).json({ message });
}
```

`err` is the failure from an earlier layer. `req.log.error({ err }, ...)` writes its details to the server log with the request context. A known 404 can return its safe message; an unexpected error returns a generic message so internal details stay in the logs. `res.status(...).json(...)` sends a response to the caller. This example logs at the central error handler so the same error is not logged again in every layer.

### H. Start the server

```js
// src/server.js
import app from './app.js';
import logger from './utils/logger.js';

const port = process.env.PORT ?? 3000;
app.listen(port, () => logger.info({ port }, 'Server started'));
```

`app.listen` starts accepting requests. Its callback runs after startup, so `logger.info` records one startup event and the port number.

For this whole flow, Pino records go to the terminal running the backend (or to the platform collecting the backend process output). `pino-http` adds the request-completed record; the controller and service add the order-specific records; the error middleware adds a failure record if something goes wrong.

## 7. Summary

- **Why log?** To understand what happened in the server and investigate problems.
- **What do we log?** Useful events, IDs, and errors. A Pino log is different from the JSON response sent to the API user.
- **Where do logs go?** Pino writes to the server process output by default. You see it in the dev terminal; a hosting platform can collect it. It is not automatically saved to a file.
- **What does `LOG_LEVEL` do?** It filters messages by severity. It does not create messages, and this project needs a `.env` loader before values in `.env` are available to Node.
- **What does `pino-pretty` do?** Makes development output easier to read. It does not change which events your code logs.
- **What does a child logger do?** Adds stable fields such as `layer: 'service'` to all messages from that module.

Example of one service event:

```js
serviceLogger.info({ orderId: 'ord-42' }, 'Order loaded');
```

This creates a server-side info log with the service's child fields, the order ID, and the message. Pino's [logger guide](https://github.com/pinojs/pino#usage), [pretty printing guide](https://github.com/pinojs/pino/blob/main/docs/pretty.md), and [`pino-http` Express example](https://github.com/pinojs/pino-http#use-as-express-middleware) provide more examples.
