class AppError extends Error {
  /**
   * @param {string}  message
   * @param {number}  statusCode 
   */
  constructor(message, statusCode = 500) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.status = statusCode >= 400 && statusCode <= 499 ? "fail" : "error";
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

//Validation Error 
class ValidationError extends AppError {
  /**
   * @param {Array<{ field: string, message: string }>} fieldErrors
   */
  constructor(fieldErrors) {
    super("Validation failed", 400);
    this.fieldErrors = fieldErrors;
  }
}

//Not-Found Error
class NotFoundError extends AppError {
  /**
   * @param {string} resource — e.g. "User", "Post"
   */
  constructor(resource = "Resource") {
    super(`${resource} not found`, 404);
  }
}

export { AppError, ValidationError, NotFoundError};
export default AppError;
