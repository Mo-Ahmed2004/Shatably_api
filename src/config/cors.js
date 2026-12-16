import cors from 'cors';
import { AppError } from '../utils/customError.js';

const normalizeOrigin = (value) => value.trim().replace(/\/+$/, '');

export function getAllowedOrigins(env = process.env) {
  const raw = [env.CLIENT_URL, env.CORS_ORIGINS]
    .filter(Boolean)
    .flatMap((entry) => entry.split(','));

  return [...new Set(raw.map(normalizeOrigin).filter(Boolean))];
}

export function createCorsOptions(env = process.env) {
  return {
    origin(origin, callback) {
      // Allow requests without an Origin header (e.g., health checks, Postman, server-to-server)
      if (!origin) {
        return callback(null, true);
      }

      const allowedOrigins = getAllowedOrigins(env);
      if (allowedOrigins.includes(normalizeOrigin(origin))) {
        return callback(null, true);
      }

      return callback(new AppError('Not allowed by CORS', 403));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    optionsSuccessStatus: 204,
  };
}

const corsMiddleware = cors(createCorsOptions());

export default corsMiddleware;

