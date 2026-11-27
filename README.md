# Shatably

Shatably is a construction and home-improvement services platform that brings clients together with skilled providers and workers. Clients can post projects, review provider profiles, receive applications or invitations, agree on contracts and milestones, and manage payments and reviews. Providers can present their trade, experience, availability, teams, and portfolio.

## Tech stack

The project is planned around the PERN stack:

<p>
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-database-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Express" src="https://img.shields.io/badge/Express.js-API-000000?logo=express&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-client-61DAFB?logo=react&logoColor=black" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-runtime-339933?logo=nodedotjs&logoColor=white" />
</p>

The current repository is focused on the Node.js and Express backend. PostgreSQL and React describe the planned full-stack architecture; they are not listed as dependencies in the current backend `package.json`.

### Dependencies in the backend manifest

**Runtime dependencies**

<p>
  <img alt="Express 5" src="https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white" />
  <img alt="swagger-jsdoc" src="https://img.shields.io/badge/swagger--jsdoc-OpenAPI%20generator-85EA2D" />
  <img alt="swagger-ui-express" src="https://img.shields.io/badge/swagger--ui--express-API%20docs-85EA2D" />
  <img alt="pino-http" src="https://img.shields.io/badge/pino--http-11.x-68727D" />
</p>

**Development dependencies**

<p>
  <img alt="Nodemon" src="https://img.shields.io/badge/Nodemon-3.x-76D04B?logo=nodemon&logoColor=white" />
  <img alt="Pino" src="https://img.shields.io/badge/Pino-10.x-68727D" />
  <img alt="pretty" src="https://img.shields.io/badge/pretty-2.x-68727D" />
</p>

These badges reflect the dependency groups in [`package.json`](package.json). The versions shown are major-version ranges from the manifest.

## Entity relationship diagram

The ERD outlines the main platform entities and their relationships, including users and account types, job posts and applications, providers and teams, contracts and milestones, payments, reviews, notifications, and chat.

![Shatably entity relationship diagram](assets/shatably-eerd.png)

## Repository guide

This repository contains the backend starter structure, its package configuration, and development guides. The backend source is organized into routes, controllers, services, repositories, models, middleware, validation, configuration, migrations, and utilities. See the guides for the intended architecture and implementation patterns:

- [Backend architecture guide](docs/backend_architecture_documentation.md) — layer responsibilities, request flow, and directory layout.
- [Express error handling guide](docs/express_error_handling_guide.md) — operational, programming, and infrastructure errors in Express 5.
- [Pino logging guide](docs/Logging.md) — structured logging and request logging examples.

## Run the backend

Install dependencies and start the development server:

```sh
npm install
npm run dev
```

The `start` script runs the server with Node.js. The application is under active development; consult the guides for architecture and examples.
