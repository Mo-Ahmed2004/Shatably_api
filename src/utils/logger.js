// ─── Application Logger (Pino) ────────────────────────────────────────────────
import pino from "pino";

const isDev = process.env.NODE_ENV === "development";

const logger = pino({
  level: process.env.LOG_LEVEL || (isDev ? "debug" : "info"),

  // pino-pretty for local development; raw JSON in production
  transport: isDev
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
