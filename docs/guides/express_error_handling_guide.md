# Express 5 Error Handling & Classification Guide

In Express 5, any route handler returning a Promise (such as an `async` function) automatically passes rejected promises and thrown errors to your global error middleware. This guide breaks down the three core error types, how `isOperational` is determined, and how your Express 5 middleware handles each situation.

---

## Key Rule: The `new CustomError()` Distinction

The core difference in how errors are recognized by the global middleware comes down to instantiation:

* **Operational Errors:** Created explicitly in your code using `new CustomError()` (e.g., `new AppError('Invalid credentials', 400)`). These classes set an instance property `this.isOperational = true`.
* **Non-Operational & Infrastructure Errors:** Thrown natively by the JavaScript engine (`TypeError`, `SyntaxError`) or third-party libraries (`MongooseError`, `MongoNetworkError`). Because they bypass `new CustomError()`, their `isOperational` property is `undefined` (falsy).

---

## 1. Operational Errors (Predicted & Client-Driven)

Operational errors are expected runtime failures caused by invalid client requests, failed business logic, or predictable validation issues.

### Functions & Triggers That Cause Operational Errors

* **Mongoose Model Methods:** `User.create()`, `doc.save()`, or `User.findOneAndUpdate()` (triggering `ValidationError` or duplicate key error code `11000`). *Note: In production, these driver errors are caught and transformed into a `new AppError()` before sending.*
* **Authentication / Security Libraries:** `jwt.verify()` (throwing `TokenExpiredError` or `JsonWebTokenError`), `bcrypt.compare()` returning `false`.
* **Express Body Parsers:** `express.json()` middleware failing internally when `JSON.parse()` receives malformed JSON strings from the request body.
* **Custom Error Instantiation:** Explicitly executing `throw new AppError('Invalid credentials', 401)` inside business logic.

### Example Scenario

A user attempts to register with an email address that already exists in the database. A controller checks credentials and explicitly throws `new AppError("Email already registered", 400)`.

### How Express 5 & Middleware Handle It

1. **Express 5 Capture:** Because the controller is an `async` function, Express 5 automatically captures the rejection and passes the error to `next(err)` without requiring `try/catch` or wrapper functions.
2. **Flagging:** Because it was created via `new CustomError()`, `err.isOperational === true`.
3. **HTTP Response:** The middleware sends an appropriate 4xx status code (e.g., `400 Bad Request` or `401 Unauthorized`) along with a friendly message (`"Email already registered"`).
4. **Security & Logging:** No internal stack traces or database schema details are exposed to the client. Server logs treat this as a standard user error rather than a critical system failure.

---

## 2. Non-Operational Errors (Programming Bugs)

Non-Operational errors are unpredicted bugs in your backend JavaScript code. They represent defects in logic, syntax errors at runtime, or unexpected null references.

### Functions & Triggers That Cause Non-Operational Errors

* **Null / Undefined Property Access:** Accessing properties on missing objects, such as `req.user.profile.avatar` when `req.user` or `profile` is `undefined` (throwing `TypeError`).
* **Invalid Function Calls:** Calling non-existent methods, e.g., `user.getRole()` when `getRole` is not defined on the object (throwing `TypeError`).
* **Runtime Data Parsing:** Calling `JSON.parse(untrustedVariable)` directly inside custom route handlers on non-JSON data (throwing `SyntaxError`).
* **Type Conversion Issues:** Performing array or math operations on unexpected data structures (e.g., calling `.map()` on an object).

### Example Scenario

A developer writes `const userRole = req.user.role;` in a route that forgot to run the authentication middleware first. At runtime, `req.user` is `undefined`, causing JavaScript to natively throw `TypeError: Cannot read properties of undefined (reading 'role')`.

### How Express 5 & Middleware Handle It

1. **Express 5 Capture:** The synchronous runtime exception inside the `async` handler causes the function's returned Promise to reject immediately. Express 5 intercepts this rejection and forwards the `TypeError` to `next(err)`.
2. **Flagging:** Because this error was thrown natively by JavaScript and did not pass through `new CustomError()`, `err.isOperational` is `undefined` (falsy).
3. **Production Behavior:** To prevent security leaks, the middleware hides the raw `TypeError` and stack trace from the client, returning a generic `500 Internal Server Error` with the message `"Something went wrong on our end!"`.
4. **Development & Logging Behavior:** In development, full error details and stack traces are returned to help developers fix the bug. In production, the raw error and stack trace are logged to `console.error` or monitoring tools (e.g., Sentry, Datadog).

---

## 3. Infrastructure & System Errors (Outages & I/O)

Infrastructure errors occur when external dependencies, physical hardware, or network connections fail. While operational in system design, they are unpredicted within application code execution.

### Functions & Triggers That Cause Infrastructure Errors

* **Database Driver Operations:** `mongoose.connect()`, `User.find()`, or Redis queries when the database server crashes or network partitions occur (throwing `MongooseServerSelectionError`, `MongoNetworkError`, or `ECONNREFUSED`).
* **File System Operations:** Promisified file system calls like `fs.promises.readFile()` or `fs.promises.writeFile()` attempting to access missing file paths or restricted permissions (throwing `ENOENT` or `EACCES`).
* **External HTTP Requests:** `axios.get()` or `fetch()` calls to third-party APIs that time out, return 5xx responses, or fail DNS resolution (`ETIMEDOUT`, `ENOTFOUND`).

### Example Scenario

Your Node.js app attempts to query user profiles via `await User.find()`, but the MongoDB instance has crashed or a firewall rule is dropping packets, causing a network connection timeout.

### How Express 5 & Middleware Handle It

1. **Express 5 Capture:**
   * **For Promise-based functions** (`await User.find()` or `await fs.promises.readFile()`): Express 5 catches the rejected promise automatically and forwards the error to `next(err)`.
   * **For Legacy Callback functions** (e.g., traditional `fs.readFile(path, (err, data) => ...)`): Express 5 cannot automatically intercept callback errors; developers must manually pass `if (err) return next(err);`.
2. **Flagging:** Raw third-party driver errors bypass `new CustomError()`, so `err.isOperational` is `undefined` (falsy).
3. **HTTP Response:** The middleware sends a generic `500 Internal Server Error` to the user to shield sensitive infrastructure details (e.g., internal database IP addresses, file directory paths, or cluster names).
4. **Logging & Alerting:** The middleware logs the raw connection error to server logs so DevOps and backend engineers can restore the service.

---

## Summary Matrix

| Error Type | Instantiated via `new CustomError()`? | `isOperational` Flag | Express 5 Catching | Client Response (Production) | Server Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Operational** | ✅ **Yes** | `true` | Automatic (Async/Promise) | 4xx Status + Friendly Message | Standard response handling |
| **Non-Operational** | ❌ **No** (Native JS) | `undefined` (falsy) | Automatic (Async/Promise) | `500` Generic Message | Alert developers / Log stack trace |
| **Infrastructure** | ❌ **No** (Third-party driver) | `undefined` (falsy) | Automatic for Promises; Manual for Callbacks | `500` Generic Message | Alert DevOps / Log infrastructure logs |

---

## Code Implementation Example

### 1. Custom Error Class (`AppError.js`)

```javascript
class AppError extends Error {
  constructor(message, statusCode) {
    super(message);

    this.statusCode = statusCode;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    
    // Explicitly flag this as an operational (predicted) error
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export default AppError;
```

### 2. Global Error Middleware (`globalError.js`)

```javascript
import AppError from './AppError.js';

// Development response: Send full details for debugging
const sendToDev = (err, res) => {
  return res.status(err.statusCode).json({
    status: err.status,
    error: err,
    message: err.message,
    stack: err.stack
  });
};

// Production response: Leak minimal details for security
const sendToProd = (err, res) => {
  // A) Operational, trusted error: send message to client
  if (err.isOperational) {
    return res.status(err.statusCode).json({
      status: err.status,
      message: err.message
    });
  }

  // B) Programming or non-operational error: don't leak error details
  console.error('ERROR 💥', err); // Log full error details to server console

  return res.status(500).json({
    status: 'error',
    message: 'Something went wrong on our end!'
  });
};

// Mongoose / Driver Error Transformers for Production
const handleCastErrorDB = (err) => new AppError(`Invalid ${err.path}: ${err.value}`, 400);
const handleDuplicateFieldsDB = (err) => new AppError(`Duplicate field value. Please use another!`, 400);

// Main Global Error Middleware Function
const globalError = (err, req, res, next) => {
  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  if (process.env.NODE_ENV === 'development') {
    sendToDev(err, res);
  } else {
    let error = Object.create(err);
    error.message = err.message;

    // Transform known database driver errors into operational AppErrors
    if (error.name === 'CastError') error = handleCastErrorDB(error);
    if (error.code === 11000) error = handleDuplicateFieldsDB(error);

    sendToProd(error, res);
  }
};

export default globalError;
```

### 3. Registering Middleware in Express 5 (`app.js`)

```javascript
import express from 'express';
import globalError from './globalError.js';
import AppError from './AppError.js';

const app = express();
app.use(express.json());

// Example Route with Express 5 (No try/catch or async-handler needed!)
app.get('/api/users/:id', async (req, res) => {
  const user = await User.findById(req.params.id);
  
  if (!user) {
    // Explicitly instantiate operational error
    throw new AppError('No user found with that ID', 404);
  }

  res.status(200).json({ status: 'success', data: { user } });
});

// Handle undefined routes
app.all('*', (req, res, next) => {
  next(new AppError(`Cannot find ${req.originalUrl} on this server!`, 404));
});

// Global Error Handling Middleware (must be registered last)
app.use(globalError);

export default app;
```