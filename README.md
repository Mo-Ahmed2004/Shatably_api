# Shatably

Shatably is a construction and home-improvement services platform that brings clients together with skilled providers and workers. Clients can post projects, review provider profiles, receive applications or invitations, agree on contracts and milestones, and manage payments and reviews. Providers can present their trade, experience, availability, teams, and portfolio.

## Tech stack

The project is built around the PERN stack:

<p>
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-database-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7.x-2D3748?logo=prisma&logoColor=white" />
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-client-61DAFB?logo=react&logoColor=black" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-runtime-339933?logo=nodedotjs&logoColor=white" />
  <img alt="Zod 4" src="https://img.shields.io/badge/Zod-4.x-3E67B1?logo=zod&logoColor=white" />
</p>

This repository hosts the **Node.js + Express 5 + PostgreSQL (Prisma 7)** backend API.

### Dependencies in the backend manifest

**Runtime dependencies**

<p>
  <img alt="Express 5" src="https://img.shields.io/badge/express-5.x-000000?logo=express&logoColor=white" />
  <img alt="@prisma/client" src="https://img.shields.io/badge/@prisma/client-7.x-2D3748?logo=prisma&logoColor=white" />
  <img alt="Zod 4" src="https://img.shields.io/badge/zod-4.x-3E67B1?logo=zod&logoColor=white" />
  <img alt="pino-http" src="https://img.shields.io/badge/pino--http-11.x-68727D" />
  <img alt="swagger-jsdoc" src="https://img.shields.io/badge/swagger--jsdoc-6.x-85EA2D" />
  <img alt="swagger-ui-express" src="https://img.shields.io/badge/swagger--ui--express-5.x-85EA2D" />
</p>

| Package | Version | Purpose |
| :--- | :--- | :--- |
| `express` | `^5.3.0` | HTTP server, routing, and automatic async error forwarding |
| `@prisma/client` | `^7.10.1` | Type-safe PostgreSQL query builder generated from `prisma/schema.prisma` |
| `zod` | `^4.6.7` | Request validation (`body`, `params`, `query`) and data transformation |
| `pino-http` | `^11.0.0` | Automatic HTTP request/response logging middleware |
| `swagger-jsdoc` | `^6.3.0` | Generates OpenAPI 3.0 specification from `docs/yaml/**/*.yaml` |
| `swagger-ui-express` | `^5.0.1` | Serves interactive Swagger UI at `/api-docs` |

**Development dependencies**

<p>
  <img alt="Prisma CLI" src="https://img.shields.io/badge/prisma-7.x-2D3748?logo=prisma&logoColor=white" />
  <img alt="dotenv" src="https://img.shields.io/badge/dotenv-18.x-ECD53F?logo=dotenv&logoColor=black" />
  <img alt="Nodemon" src="https://img.shields.io/badge/nodemon-3.x-76D04B?logo=nodemon&logoColor=white" />
  <img alt="Pino" src="https://img.shields.io/badge/pino-10.x-68727D" />
  <img alt="pretty" src="https://img.shields.io/badge/pretty-2.x-68727D" />
</p>

| Package | Version | Purpose |
| :--- | :--- | :--- |
| `prisma` | `^7.10.1` | Prisma CLI for migrations, client generation, seeding, and Studio |
| `dotenv` | `^18.0.10` | Loads `.env` variables for Prisma CLI configuration (`prisma7.config.ts`) |
| `nodemon` | `^3.1.14` | Auto-restarts the dev server on file changes |
| `pino` | `^10.4.0` | Fast structured JSON logger used across the app |
| `pretty` | `^2.0.0` | Pretty formatting helper for development logs |

> All versions reflect the ranges in [`package.json`](package.json).

## Entity relationship diagram

The ERD outlines the main platform entities and their relationships, including users and account types, job posts and applications, providers and teams, contracts and milestones, payments, reviews, notifications, and chat.

![Shatably entity relationship diagram](assets/shatably-eerd.png)

## Documentation & guides

The backend follows a layered MVC architecture (`Routes → Validation → Controllers → Services → Repositories → PostgreSQL`). Start with the guides in `docs/`:

- [Request lifecycle guide](docs/request_lifecycle.md) — end-to-end walkthrough for building a new endpoint, from Prisma migration to Swagger docs.
- [Backend architecture guide](docs/backend_architecture_documentation.md) — layer responsibilities, request flow, and directory layout.
- [Prisma ORM guide](docs/prisma_guide.md) — Prisma 7 setup, MVC integration, CLI commands, and migrations vs. seeds.
- [Zod validation guide](docs/zod_validation_guide.md) — schema validation, middleware factory, and error integration.
- [Express error handling guide](docs/express_error_handling_guide.md) — operational, programming, and infrastructure errors in Express 5.
- [Pino logging guide](docs/Logging.md) — structured logging and request logging examples.
- [Swagger documentation tutorial](docs/swagger_documentation_tutorial.md) — writing OpenAPI YAML specs for endpoints.

## Run the backend

1. Install dependencies and configure `.env` (see `.env.example`):

   ```sh
   npm install
   ```

2. Generate the Prisma client and apply migrations:

   ```sh
   npm run prisma:generate
   npm run prisma:migrate
   ```

3. Start the server:

   ```sh
   npm run dev     # development (nodemon)
   npm start       # production (node)
   ```

Once running, interactive API documentation is available at `http://localhost:3000/api-docs`.

### Available scripts

| Script | Command | When to use |
| :--- | :--- | :--- |
| `npm run dev` | `nodemon src/server.js` | Local development with auto-reload |
| `npm start` | `node src/server.js` | Production server startup |
| `npm run prisma:generate` | `npx prisma generate` | Regenerate Prisma Client after schema changes |
| `npm run prisma:migrate` | `npx prisma migrate dev` | Create and apply migrations in development |
| `npm run prisma:deploy` | `npx prisma migrate deploy` | Apply pending migrations in production/CI |
| `npm run prisma:studio` | `npx prisma studio` | Open visual database browser |
| `npm run prisma:seed` | `npx prisma db seed` | Run database seed script |
