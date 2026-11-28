// ─── Global Error Handler ─────────────────────────────────────────────────────
import { ZodError } from "zod";
import { AppError, ValidationError } from "../utils/customError.js";

// ─── Third-Party Error Normalizers ────────────────────────────────────────────

function handleZodError(err) {
  if (!(err instanceof ZodError)) return null;
  const fieldErrors = err.issues.map((issue) => ({
    field: issue.path.join(".") || "unknown",
    message: issue.message,
  }));
  return new ValidationError(fieldErrors);
}

function handlePrismaKnownError(err) {
  // Prisma 7 known request errors have err.code like "P2002", "P2025", etc.
  if (err.constructor?.name !== "PrismaClientKnownRequestError") return null;

  switch (err.code) {
    case "P2002": {
      // Unique constraint violation
      const target = err.meta?.target;
      const fields = Array.isArray(target) ? target.join(", ") : target || "field";
      return new AppError(`Duplicate value: ${fields} already exists`, 409);
    }
    case "P2003":
      // Foreign key constraint violation
      return new AppError("Referenced record does not exist", 400);
    case "P2025":
      // Record not found (update/delete on missing row)
      return new AppError("Record not found", 404);
    default:
      return null; // let it fall through as a 500
  }
}

function handlePrismaValidationError(err) {
  if (err.constructor?.name !== "PrismaClientValidationError") return null;
  return new AppError("Invalid database query — check your data types", 400);
}

function handleJSONSyntaxError(err) {
  if (err.type !== "entity.parse.failed") return null;
  return new AppError("Malformed JSON in request body", 400);
}

// Add more normalizers here (JWT, bcrypt, etc.) as the project grows.
const normalizers = [
  handleZodError,
  handlePrismaKnownError,
  handlePrismaValidationError,
  handleJSONSyntaxError,
];

// ─── Response Helpers ─────────────────────────────────────────────────────────

function sendDev(err, res) {
  const body = {
    status: err.status || "error",
    message: err.message,
    stack: err.stack,
  };
  if (err instanceof ValidationError) body.errors = err.fieldErrors;
  return res.status(err.statusCode || 500).json(body);
}

function sendProd(err, res) {
  // Operational errors: safe to show the message to the client
  if (err.isOperational) {
    const body = {
      status: err.status,
      message: err.message,
    };
    if (err instanceof ValidationError) body.errors = err.fieldErrors;
    return res.status(err.statusCode).json(body);
  }

  // Non-operational (bugs / unknown): hide details
  return res.status(500).json({
    status: "error",
    message: "Something went wrong on our end!",
  });
}

// ─── Main Handler ─────────────────────────────────────────────────────────────
const globalError = (err, req, res, next) => {
  // If headers were already sent, delegate to Express's default handler
  if (res.headersSent) {
    return next(err);
  }

  // Ensure non-Error throws (e.g. throw "boom") are wrapped safely
  if (!(err instanceof Error)) {
    err = new Error(typeof err === "string" ? err : "Unknown error");
  }

  // 1. Try to normalise the error into an AppError
  for (const normalise of normalizers) {
    const converted = normalise(err);
    if (converted) {
      err = converted;
      break;
    }
  }

  // 2. Default statusCode / status if still raw
  err.statusCode = err.statusCode || 500;
  err.status = err.status || "error";

  // 3. Log — pino-http attaches req.log; fall back to console in edge cases
  const log = req.log || console;
  if (err.isOperational && err.statusCode < 500) {
    log.warn({ err, statusCode: err.statusCode }, err.message);
  } else {
    log.error({ err, statusCode: err.statusCode }, err.message);
  }

  // 4. Respond
  if (process.env.NODE_ENV === "development") {
    sendDev(err, res);
  } else {
    sendProd(err, res);
  }
};

export default globalError;
