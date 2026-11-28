import { ValidationError } from "../utils/customError.js";

/**
 * @param {Object} schemas
 * @param {import("zod").ZodType} [schemas.body]   — schema for req.body
 * @param {import("zod").ZodType} [schemas.params] — schema for req.params
 * @param {import("zod").ZodType} [schemas.query]  — schema for req.query
 */
const validate = (schemas) => {
  return async (req, res, next) => {
    const fieldErrors = [];

    for (const source of ["params", "query", "body"]) {
      const schema = schemas[source];
      if (!schema) continue;

      // safeParseAsync handles both sync and async refines/transforms
      const result = await schema.safeParseAsync(req[source]);

      if (!result.success) {
        for (const issue of result.error.issues) {
          fieldErrors.push({
            field: issue.path.join(".") || source,
            message: issue.message,
          });
        }
      } else {
        if (source === "query") {
          Object.defineProperty(req, "query", {
            value: result.data,
            writable: true,
            configurable: true,
          });
        } else {
          req[source] = result.data;
        }
      }
    }

    if (fieldErrors.length > 0) {
      return next(new ValidationError(fieldErrors));
    }

    next();
  };
};

export default validate;
