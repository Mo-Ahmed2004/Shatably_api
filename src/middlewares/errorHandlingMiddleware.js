import { ZodError } from "zod";
import { AppError, ValidationError } from "../utils/customError.js";

//Errors coming From zod
function handleZodError(err) {
  if (!(err instanceof ZodError)) return null;
  const fieldErrors = err.issues.map((issue) => ({
    field: issue.path.join(".") || "unknown",
    message: issue.message,
  }));
  return new ValidationError(fieldErrors);
}

//Prisma7 errors
function handlePrismaKnownError(err) {
  if (err.constructor?.name !== "PrismaClientKnownRequestError") return null;

  switch (err.code) {
    case "P2000":
      // Value too long for column
      return new AppError("One of the provided values is too long", 400);
    case "P2002": {
      //Unique
      const target =
        err.meta?.target ?? err.meta?.driverAdapterError?.cause?.constraint?.fields;
      const fields = Array.isArray(target) ? target.join(", ") : target || "field";
      return new AppError(`Duplicate value: ${fields} already exists`, 409);
    }
    case "P2003":
      // Foreignkey 
      return new AppError("Referenced record does not exist", 400);
    case "P2020":
      // Value out of range for numeric/date column
      return new AppError("One of the provided values is out of the allowed range", 400);
    case "P2025":
      //Record not found
      return new AppError("Record not found", 404);
    default:
      return null;
  }
}
function handlePrismaValidationError(err) {
  if (err.constructor?.name !== "PrismaClientValidationError") return null;
  return new AppError("Invalid request data — please check your input values", 400);
}

//Invalid Parsed json
function handleJSONSyntaxError(err) {
  if (err.type !== "entity.parse.failed") return null;
  return new AppError("Malformed JSON in request body", 400);
}

//Multer (file upload) limits
function handleMulterError(err) {
  if (err.name !== "MulterError") return null;
  switch (err.code) {
    case "LIMIT_FILE_SIZE":
      return new AppError("File is too large", 400);
    case "LIMIT_FILE_COUNT":
    case "LIMIT_UNEXPECTED_FILE":
      return new AppError("Too many files or unexpected file field", 400);
    default:
      return new AppError("Invalid file upload", 400);
  }
}


const normalizers = [
  handleZodError,
  handlePrismaKnownError,
  handlePrismaValidationError,
  handleJSONSyntaxError,
  handleMulterError,
];

//Response Helpers(Dev/Prod)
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

//Main Handler
const globalError = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  // Ensure non-Error throws
  if (!(err instanceof Error)) {
    err = new Error(typeof err === "string" ? err : "Unknown error");
  }

  for (const normalise of normalizers) {
    const converted = normalise(err);
    if (converted) {
      err = converted;
      break;
    }
  }

  // Default statusCode
  err.statusCode = err.statusCode || 500;
  err.status = err.status || "error";

  //Log — pino-http attaches req.log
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
