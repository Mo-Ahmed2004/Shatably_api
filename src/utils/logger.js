// ─── Application Logger (Pino) ────────────────────────────────────────────────
import { createRequire } from "node:module";
import pino from "pino";

const isDev = process.env.NODE_ENV === "development";
const require = createRequire(import.meta.url);

const hasPinoPretty = (() => {
  if (!isDev) return false;
  try {
    require.resolve("pino-pretty");
    return true;
  } catch {
    return false;
  }
})();

const logger = pino({
  level: process.env.LOG_LEVEL || (isDev ? "debug" : "info"),

  // pino-pretty for local development when installed; raw JSON otherwise
  transport: hasPinoPretty
    ? { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss" } }
    : undefined,

  // Redact sensitive headers, cookies, tokens, and credentials from logs
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'res.headers["set-cookie"]',
      "password",
      "*.password",
      "oldPassword",
      "*.oldPassword",
      "newPassword",
      "*.newPassword",
      "confirmPassword",
      "*.confirmPassword",
      "token",
      "*.token",
      "refreshToken",
      "*.refreshToken",
      "accessToken",
      "*.accessToken",
      "resetUrl",
      "*.resetUrl",
    ],
    censor: "[REDACTED]",
  },
});

export default logger;
