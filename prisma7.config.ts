import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "node --env-file-if-exists=.env prisma/seed.js",
  },
  datasource: {
    url: env("DATABASE_URL_UNPOOLED"), //Takes the unpooled string ->migrations and seed
  },
});
