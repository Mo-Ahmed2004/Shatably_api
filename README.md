# Shatably

## Project overview

Shatably is a construction and home-improvement services platform designed to connect clients with skilled providers and workers. Its domain includes project posts, provider profiles, applications and invitations, contracts and milestones, payments, reviews, notifications, and chat.

This repository contains the backend REST API built with Node.js, Express, PostgreSQL, and Prisma. The API follows a layered MVC flow: routes, validation, controllers, services, and repositories. Current backend capabilities include authentication, request validation, structured logging, and interactive API documentation; the React client is not part of this repository.

## Technology stack

The broader platform follows a PERN architecture; this repository implements the backend API.

<p>
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-database-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7.x-2D3748?logo=prisma&logoColor=white" />
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-client-61DAFB?logo=react&logoColor=black" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-runtime-339933?logo=nodedotjs&logoColor=white" />
  <img alt="Zod 4" src="https://img.shields.io/badge/Zod-4.x-3E67B1?logo=zod&logoColor=white" />
</p>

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
| `@aws-sdk/client-s3` | `^3.1189.0` | S3-compatible client for Neon Object Storage uploads and deletes |
| `@aws-sdk/s3-request-presigner` | `^3.1189.0` | Generates short-lived presigned GET URLs for private Neon buckets |
| `@prisma/adapter-pg` | `^7.10.1` | PostgreSQL driver adapter for Prisma 7 |
| `express` | `^5.3.0` | HTTP server, routing, and automatic async error forwarding |
| `@prisma/client` | `^7.10.1` | Type-safe PostgreSQL query builder generated from `prisma/schema.prisma` |
| `argon2` | `^0.45.2` | Argon2id password hashing and verification |
| `cookie-parser` | `^1.4.7` | Parses request cookies for authentication |
| `jsonwebtoken` | `^9.0.3` | Signs and verifies access tokens |
| `multer` | `^2.5.0` | Multipart/form-data file upload parsing into memory buffers |
| `nodemailer` | `^10.6.3` | Sends password-reset emails through SMTP |
| `pg` | `^8.23.1` | PostgreSQL client and connection pool |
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

## Documentation

The backend follows a layered MVC architecture (`Routes → Validation → Controllers → Services → Repositories → PostgreSQL`). Documentation is grouped by purpose:

- **Technology guides** (`docs/technologies/`): [Authentication](docs/technologies/auth_guide.md), [Express error handling](docs/technologies/express_error_handling_guide.md), [Pino logging](docs/technologies/Logging.md), [Prisma ORM](docs/technologies/prisma_guide.md), [Swagger](docs/technologies/swagger_documentation_tutorial.md), [testing and CI](docs/technologies/testing_ci_swagger_cycle.md), and [Zod validation](docs/technologies/zod_validation_guide.md).
- **Implementations** (`docs/implementations/`): [Feature implementation plan](docs/implementations/features_implementation_plan.md) and [request lifecycle](docs/implementations/request_lifecycle.md).
- **Coding standards** (`docs/coding-standards/`): [Backend architecture and coding rules](docs/coding-standards/backend_architecture_documentation.md).
- **API specifications** (`docs/yaml/`): OpenAPI YAML files, including [auth.yaml](docs/yaml/auth.yaml).
- **Reports** (`docs/reports/`): repository reports.

## Installation and setup

### Prerequisites

- Node.js 24 and npm
- PostgreSQL 16

### Install and configure

1. Clone the repository and install dependencies from the lockfile:

   ```sh
   git clone https://github.com/Mo-Ahmed2004/Shatably.git
   cd Shatably
   npm ci
   ```

2. Create `.env` from the example:

   **Windows PowerShell**

   ```powershell
   Copy-Item .env.example .env
   ```

   **macOS/Linux**

   ```sh
   cp .env.example .env
   ```

3. Configure `DATABASE_URL_POOLED` for application connections and `DATABASE_URL_UNPOOLED` for Prisma CLI operations. Replace the sample values with PostgreSQL connection strings, for example `postgresql://USER:PASSWORD@localhost:5432/shatably`. Set `JWT_ACCESS_SECRET` to a long, unique secret. Configure `SMTP_*` settings to enable password-reset email delivery. See [.env.example](.env.example) for all available variables.

4. Generate Prisma Client, apply development migrations, and start the server:

   ```sh
   npm run prisma:generate
   npm run prisma:migrate
   npm run dev
   ```

The API is available at `http://localhost:3000`; interactive API documentation is at `http://localhost:3000/api-docs`. For production, start with `npm start` and apply committed migrations with `npm run prisma:deploy`.

### Available scripts

| Script | Purpose |
| :--- | :--- |
| `npm start` | Start the backend with Node.js |
| `npm run dev` | Start the backend with Nodemon |
| `npm test` | Run the unit test suite |
| `npm run test:unit` | Run unit and Swagger tests |
| `npm run test:integration` | Run integration tests against a separate disposable test database |
| `npm run test:watch` | Rerun unit tests when files change |
| `npm run test:coverage` | Run unit tests with coverage |
| `npm run docs:build` | Build static Swagger documentation into `dist/docs` |
| `npm run prisma:generate` | Generate Prisma Client |
| `npm run prisma:migrate` | Create and apply a development migration |
| `npm run prisma:deploy` | Apply committed migrations |
| `npm run prisma:studio` | Open Prisma Studio |
| `npm run prisma:seed` | Run the configured database seed |
