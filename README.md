# Shatably

## Overview

**Shatably** is a construction and home-improvement services platform connecting clients with skilled providers and workers across project posts, applications, invitations, contracts, milestones, payments, reviews, notifications, and chat.

This repository hosts the **backend REST API** (`Node.js` + `Express 5` + `PostgreSQL` + `Prisma 7`).

<p>
  <a href="https://shatably-website.vercel.app/"><img alt="Live Website" src="https://img.shields.io/badge/Live_Website-shatably--website.vercel.app-000000?style=for-the-badge&logo=vercel&logoColor=white" /></a>
  <a href="https://github.com/Adam-Ehab32/Shatably_Website"><img alt="Frontend Repo" src="https://img.shields.io/badge/Frontend_Repo-Shatably__Website-181717?style=for-the-badge&logo=github&logoColor=white" /></a>
</p>

## Technologies used

<p>
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24.x-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5.x-000000?style=for-the-badge&logo=express&logoColor=white" />
  <img alt="PostgreSQL 16" src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" />
  <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7.x-2D3748?style=for-the-badge&logo=prisma&logoColor=white" />
  <img alt="Zod 4" src="https://img.shields.io/badge/Zod-4.x-3E67B1?style=for-the-badge&logo=zod&logoColor=white" />
  <img alt="JWT" src="https://img.shields.io/badge/JWT-Auth-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white" />
  <img alt="Argon2" src="https://img.shields.io/badge/Argon2-Hashing-4B5563?style=for-the-badge" />
  <img alt="Pino" src="https://img.shields.io/badge/Pino-Logging-68727D?style=for-the-badge" />
  <img alt="Swagger" src="https://img.shields.io/badge/Swagger-OpenAPI_3.0-85EA2D?style=for-the-badge&logo=swagger&logoColor=black" />
  <img alt="S3 Storage" src="https://img.shields.io/badge/S3-Object_Storage-569A31?style=for-the-badge&logo=amazons3&logoColor=white" />
  <img alt="Nodemailer" src="https://img.shields.io/badge/Nodemailer-SMTP-22B573?style=for-the-badge" />
  <img alt="Vercel" src="https://img.shields.io/badge/Vercel-Deployment-000000?style=for-the-badge&logo=vercel&logoColor=white" />
</p>

## Repository structure

| Path | Description |
| :--- | :--- |
| [`api/index.js`](api/index.js) | Vercel serverless entry point |
| [`assets/shatably-eerd.png`](assets/shatably-eerd.png) | Database Entity-Relationship diagram (EERD) |
| [`prisma/`](prisma/) | [`schema.prisma`](prisma/schema.prisma), migrations, and [`seed.js`](prisma/seed.js) |
| [`src/`](src/) | Express app (`routes`, `validations`, `controllers`, `services`, `policies`, `repositories`, `middlewares`, `utils`) |
| [`tests/`](tests/) | [`unit/`](tests/unit/) and [`integration/`](tests/integration/) test suites |
| [`docs/`](docs/) | Architecture, technology guides, phase logs, and OpenAPI YAML specs |
| [`.github/`](.github/) | CI/CD workflows ([`ci.yml`](.github/workflows/ci.yml), [`deploy-docs.yml`](.github/workflows/deploy-docs.yml)) |

### Documentation

| Category | Links |
| :--- | :--- |
| **Architecture & Rules** | [Backend Architecture](docs/coding-standards/backend_architecture_documentation.md) · [Request Lifecycle](docs/implementations/request_lifecycle.md) · [Implementation Rules](docs/implementations/ImplementationRules.md) |
| **Planning & Phases** | [Features Plan](docs/implementations/features_implementation_plan.md) · [Finished Phases](docs/finished-phases/) · [Cross-Domain Tests](docs/implementations/cross_domain_tests.md) · [Test Report](docs/reports/cross-domain-tests-report.md) |
| **Tech Guides** | [Auth](docs/technologies/auth_guide.md) · [Express Errors](docs/technologies/express_error_handling_guide.md) · [Logging](docs/technologies/Logging.md) · [Prisma](docs/technologies/prisma_guide.md) · [Swagger](docs/technologies/swagger_documentation_tutorial.md) · [Testing & CI](docs/technologies/testing_ci_swagger_cycle.md) · [Zod](docs/technologies/zod_validation_guide.md) |
| **OpenAPI Specs** | [common](docs/yaml/common.yaml) · [auth](docs/yaml/auth.yaml) · [users](docs/yaml/users.yaml) · [providers](docs/yaml/providers.yaml) · [posts](docs/yaml/posts.yaml) · [applications](docs/yaml/applications.yaml) · [invitations](docs/yaml/invitations.yaml) · [contracts](docs/yaml/contracts.yaml) · [payments](docs/yaml/payments.yaml) · [reviews](docs/yaml/reviews.yaml) · [notifications](docs/yaml/notifications.yaml) · [chats](docs/yaml/chats.yaml) · [admin](docs/yaml/admin.yaml) |

## Installation and setup

Requires **Node.js 24+** and **PostgreSQL 16**.

```sh
git clone https://github.com/Mo-Ahmed2004/Shatably.git
cd Shatably
npm ci
cp .env.example .env   # On Windows PowerShell: Copy-Item .env.example .env
```

Configure `DATABASE_URL_POOLED`, `DATABASE_URL_UNPOOLED`, and `JWT_ACCESS_SECRET` in `.env` (see [`.env.example`](.env.example)), then run:

```sh
npm run prisma:generate
npm run prisma:migrate
npm run dev
```

The API runs at `http://localhost:3000` with Swagger UI at `http://localhost:3000/api-docs`.
