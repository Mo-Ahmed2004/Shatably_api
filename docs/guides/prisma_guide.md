# Prisma ORM with Express & PostgreSQL Tutorial

---

## 1. What is Prisma?

**Prisma** is a modern **ORM (Object-Relational Mapper)** and database toolkit for Node.js.

**What is an ORM?**
An ORM sits between your JavaScript code and your database. Instead of writing raw SQL strings like `SELECT * FROM "User" WHERE id = '...'` and manually converting database rows into JavaScript objects, an ORM gives you methods like `prisma.user.findUnique({ where: { id } })` that return ready-to-use JavaScript objects.

**How Prisma works in short:**
1. You describe your database tables and relationships in a single file called `prisma/schema.prisma`.
2. You run `npx prisma generate`, which reads that file and builds a tailored JavaScript client.
3. In your Express code, you import that client (`prisma`) and call methods like `prisma.user.create(...)`, `prisma.post.findMany(...)`, etc.

### Why we use Prisma in Shatably
* **Single Source of Truth (`schema.prisma`):** All tables, columns, enums, indexes, and foreign-key relations live in one readable file instead of scattered SQL scripts and model classes.
* **Version-Controlled Migrations:** Every schema change generates a timestamped SQL migration file so all teammates and production databases stay in sync.
* **Built-in SQL Injection Protection:** Both standard ORM methods and Prisma's tagged-template raw queries (`prisma.$queryRaw\`...\``) automatically parameterize inputs—user data is never executed as SQL code.
* **Relational Queries & Transactions Made Simple:** Loading nested relations (`include`) or running multi-table atomic writes (`$transaction`) takes a few lines instead of manual `JOIN` parsing and `BEGIN`/`COMMIT`/`ROLLBACK` boilerplate.
* **Prisma Studio:** A built-in visual browser (`npx prisma studio`) to inspect and edit database tables during development without pgAdmin or DBeaver.

---

## 2. ORM vs. Native Queries (When to Use Which)

Prisma ORM handles **85–90%** of typical backend endpoints cleanly. However, raw SQL is still essential for certain workloads that ORMs cannot express.

| Criteria | Use Prisma ORM | Use Native SQL (`$queryRaw` / `$executeRaw`) |
| :--- | :--- | :--- |
| **Workload** | CRUD, pagination, filtering, nested relations | Counting totals per group, complex reports, bulk operations |
| **Postgres Features** | Standard types, enums, JSON, arrays | Full-text search, `DATE_TRUNC`, geospatial queries |
| **Readability** | Very readable, looks like JavaScript objects | You write actual SQL — powerful but harder to maintain |
| **Maintenance** | Schema renames auto-propagate | Column/table renames must be updated manually in SQL strings |

### When Prisma ORM Wins

**Scenario:** Get a blog post along with its author's name and all comments.

With **raw SQL**, you would write a `JOIN`, get back duplicate rows (one per comment), and loop through them in JavaScript to group them under the post. With Prisma, it is one clean call:

```js
// Raw SQL approach (manual and error-prone):
// SELECT p.*, u.name, c.* FROM "Post" p
// JOIN "User" u ON u.id = p.author_id
// LEFT JOIN "Comment" c ON c.post_id = p.id
// WHERE p.id = $1
// ...then loop through rows and manually group comments into an array

// Prisma ORM approach (clean and automatic):
const post = await prisma.post.findUnique({
  where: { id: postId },
  include: {
    author: { select: { id: true, name: true } },
    comments: {
      orderBy: { createdAt: 'desc' },
      include: {
        author: { select: { id: true, name: true } },
      },
    },
  },
});

// Returns a clean nested object automatically:
// {
//   id: "...", title: "My Post",
//   author: { id: "...", name: "Ahmed" },
//   comments: [
//     { id: "...", text: "Great!", author: { name: "Sara" } },
//   ]
// }
```

**Why ORM wins here:** Prisma handles the `JOIN`, removes duplicate rows, and nests the results automatically. With raw SQL you would have to do all of that manually.

---

### When Native SQL Wins

> **Security Rule:** Always use Prisma's **tagged template** syntax (`prisma.$queryRaw\`...\``). Never concatenate user input into strings. Tagged templates automatically convert `${value}` into a safe parameterized `$1` binding.

**Scenario 1 — "How many posts were created each month?"**

Prisma's ORM has no built-in way to group dates by month. PostgreSQL's `DATE_TRUNC` function does it in one query:

```js
const monthlyStats = await prisma.$queryRaw`
  SELECT
    DATE_TRUNC('month', created_at) AS "month",
    COUNT(*)::int AS "postCount"
  FROM "Post"
  GROUP BY DATE_TRUNC('month', created_at)
  ORDER BY "month" DESC;
`;
// Returns: [{ month: "2026-11-01T00:00:00.000Z", postCount: 23 }, ...]
```

**Why Native SQL wins:** `DATE_TRUNC` is a PostgreSQL function. Prisma ORM cannot call PostgreSQL functions—it can only filter, sort, and group by exact column values.

---

**Scenario 2 — Full-Text Search on user names**

```js
const results = await prisma.$queryRaw`
  SELECT id, name, email
  FROM "User"
  WHERE to_tsvector('english', name) @@ plainto_tsquery('english', ${searchTerm})
  LIMIT 20;
`;
```

**Why Native SQL wins:** Prisma ORM only supports exact matches or simple `contains`/`startsWith` filters. PostgreSQL's full-text search is a database-engine feature Prisma cannot express.

---

**Scenario 3 — Count posts per author (Grouped Aggregation)**

```js
const counts = await prisma.$queryRaw`
  SELECT
    u.id,
    u.name,
    COUNT(p.id)::int AS "postCount"
  FROM "User" u
  LEFT JOIN "Post" p ON p.author_id = u.id
  GROUP BY u.id, u.name
  ORDER BY "postCount" DESC;
`;
```

**Why Native SQL wins:** Complex `GROUP BY` with `LEFT JOIN` and ordering on the aggregate is simpler and more flexible in raw SQL.

---

## 3. Installing Prisma in Express & Initializing It

Our backend uses **Node.js ES Modules** (`"type": "module"` in `package.json`) and **Express 5**.

### Key Terms Before We Start

* **`npm`** (Node Package Manager): The tool that **installs** JavaScript packages into `node_modules/` and records them in `package.json`.
* **`npx`** (Node Package eXecute): A tool bundled with `npm` that **runs** a CLI command from an installed package without needing its full path. For example, `npx prisma migrate dev` runs `./node_modules/.bin/prisma migrate dev` for you.
* **`devDependency` vs. `dependency`:**
  * A **dependency** (`npm install <pkg>`) is code your Express server **needs at runtime** to serve requests — it ships to production.
  * A **devDependency** (`npm install -D <pkg>`) is a tool you only need **during development** (like the Prisma CLI or `nodemon`) — not needed in production.
* **Client (in Prisma context):** `@prisma/client` is **not** a frontend/browser library. It is a **Node.js runtime library** that your Express backend imports to send queries to PostgreSQL.

---

### Step 1: Install Prisma 7 Packages

Pin the major version to `^7` to avoid Prisma 8 release candidates:

```sh
# 1. Prisma CLI — development tool only
npm install -D prisma@^7 dotenv

# 2. Prisma Client — runtime library used by Express
npm install @prisma/client@^7
```

What each package does:
* **`prisma` (devDependency):** The CLI tool. Provides commands like `npx prisma init`, `npx prisma generate`, `npx prisma migrate dev`, and `npx prisma studio`. Your Express server **never imports this package** — it is only used in the terminal while you develop.
* **`dotenv` (devDependency):** Loads environment variables from `.env` when the Prisma CLI reads `prisma7.config.ts`.
* **`@prisma/client` (dependency):** The runtime database client. This is what your Express code actually imports (`import { PrismaClient } from '@prisma/client'`). It connects to PostgreSQL and executes your queries.

---

### Step 2: Initialize Prisma for PostgreSQL

```sh
npx prisma init --datasource-provider postgresql
```

This scaffolds all the necessary files. Add your database connection string to `.env`:

```env
NODE_ENV="development"
PORT=3000
DATABASE_URL="postgresql://<user>:<password>@<host>:5432/<dbname>?sslmode=require"
```

> **Never commit `.env` to Git.** Only commit `.env.example` with placeholder values.

---

### Generated Files & What Each One Does

After `npx prisma init`, your project gains these files:

```text
YourProject/
├── prisma/
│   ├── schema.prisma     # 1. Your tables, columns, relations, enums, and indexes
│   └── migrations/       # 2. Auto-generated SQL history (created when you run migrate)
├── prisma7.config.ts     # 3. Prisma 7 CLI config — schema path, migrations path, DATABASE_URL
├── .env                  # 4. Secret DATABASE_URL — never commit to Git
└── node_modules/
    └── .prisma/client/   # 5. Generated client code — rebuilt by `npx prisma generate`
```

| File | Created By | What It Does |
| :--- | :--- | :--- |
| `prisma/schema.prisma` | `npx prisma init` | Defines every table, column, relation, enum, and index. The single source of truth for your database structure. |
| `prisma/migrations/` | `npx prisma migrate dev` | Holds one timestamped folder per schema change, each containing the raw SQL (`migration.sql`) that was applied. Commit this to Git. |
| `prisma7.config.ts` | `npx prisma init` | Prisma CLI configuration. Tells the CLI where `schema.prisma` and `migrations/` are, and loads `DATABASE_URL` via `env("DATABASE_URL")`. Lives in the **project root** (not `src/`). |
| `.env` | `npx prisma init` | Stores `DATABASE_URL`. Gitignored — never committed. |
| `node_modules/.prisma/client/` | `npx prisma generate` | The auto-generated client code with methods matching your exact schema (e.g. `prisma.user`, `prisma.post`). Rebuilt every time you change `schema.prisma`. |

---

## 4. How to Use Prisma Through Our Project MVC Structure

Per [backend_architecture_documentation.md](file:///d:/others/Shatably/docs/backend_architecture_documentation.md), Shatably strictly isolates layers. Here is how Prisma fits in:

```text
prisma/schema.prisma          ---> Defines tables, columns, relations, enums
src/config/DBconnection.js    ---> Creates and exports the singleton `prisma` client
src/repositories/             ---> ONLY layer that imports and calls `prisma`
src/services/                 ---> Business rules and validation; throws customError
src/controllers/              ---> Extracts req inputs, calls service, returns res JSON
src/routes/                   ---> Maps HTTP methods & URLs to controllers
src/middlewares/              ---> Global error handler (catches Prisma errors too)
```

### Golden Rules
1. **Never import `prisma` inside a controller or route.** Controllers → Services → Repositories → `prisma`.
2. **Keep services database-agnostic.** Services call repository functions by name; they never touch Prisma or SQL directly.
3. **Throw `customError` in services** when business rules fail (e.g., `404` for a missing record, `403` for an unauthorized user).

---

### Complete Blog Example (End-to-End)

#### Step 1: Define the Schema (`prisma/schema.prisma`)

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id        String   @id @default(uuid())
  name      String
  email     String   @unique
  posts     Post[]
  createdAt DateTime @default(now()) @map("created_at")
}

model Post {
  id        String   @id @default(uuid())
  title     String
  content   String
  published Boolean  @default(false)
  authorId  String   @map("author_id")
  author    User     @relation(fields: [authorId], references: [id], onDelete: Cascade)
  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@index([published])
}
```

Schema annotation glossary:
* `@id` → Primary key column.
* `@default(uuid())` → Database auto-generates a UUID on insert.
* `@unique` → Adds a `UNIQUE` constraint — no duplicate emails.
* `@map("author_id")` → JavaScript field is `authorId`; PostgreSQL column is `author_id`.
* `posts Post[]` → One-to-many: one user has many posts.
* `@relation(...)` → Declares `authorId` as a foreign key pointing to `User.id`.
* `onDelete: Cascade` → Deleting a user automatically deletes all their posts.
* `@@index([published])` → Database index for fast filtering by `published`.
* `@updatedAt` → Automatically set to the current timestamp on every update.

Apply the schema to PostgreSQL:

```sh
npx prisma migrate dev --name init_blog
```

---

#### Step 2: Create the Prisma Singleton (`src/config/DBconnection.js`)

Create **one shared `PrismaClient` instance** exported from `src/config/DBconnection.js`. Never call `new PrismaClient()` in multiple files — each instance opens its own connection pool, which would exhaust your database connections.

```js
import { PrismaClient } from '@prisma/client';
import logger from '../utils/logger.js';

const prisma = new PrismaClient({
  // In development: log every SQL query so you can debug what Prisma sends to PostgreSQL
  // In production: only log warnings and errors
  log:
    process.env.NODE_ENV === 'development'
      ? ['query', 'warn', 'error']
      : ['warn', 'error'],
});

export async function connectDB() {
  try {
    await prisma.$connect();
    logger.info('Connected to PostgreSQL via Prisma');
  } catch (error) {
    logger.error({ err: error }, 'Failed to connect to PostgreSQL');
    process.exit(1); // Crash fast — no point running without a DB
  }
}

export async function disconnectDB() {
  await prisma.$disconnect();
  logger.info('Disconnected from PostgreSQL');
}

// Every repository imports this ONE instance
export default prisma;
```

Wire it up in `src/server.js` so the connection opens before any request is handled:

```js
import app from './app.js';
import logger from './utils/logger.js';
import { connectDB, disconnectDB } from './config/DBconnection.js';

const port = process.env.PORT ?? 3000;

await connectDB(); // Connect to DB first
const server = app.listen(port, () => logger.info({ port }, 'Server started'));

process.on('SIGINT', async () => {
  await disconnectDB(); // Clean disconnect on Ctrl+C
  server.close(() => process.exit(0));
});
```

---

#### Step 3: Repository (`src/repositories/postRepository.js`)

The repository is the **only file that imports `prisma`**. It encapsulates all database queries — both ORM and raw SQL.

```js
import prisma from '../config/DBconnection.js';

// CREATE
export const createPost = async (data) => {
  return prisma.post.create({
    data,
    include: { author: { select: { id: true, name: true } } },
  });
};

// READ ONE
export const findPostById = async (id) => {
  return prisma.post.findUnique({
    where: { id },
    include: {
      author: { select: { id: true, name: true } },
    },
  });
};

// READ MANY — paginated list of published posts
export const findPublishedPosts = async ({ skip = 0, take = 10 }) => {
  const where = { published: true };

  // $transaction runs both queries in one round-trip to the DB
  const [items, total] = await prisma.$transaction([
    prisma.post.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: 'desc' },
      include: { author: { select: { id: true, name: true } } },
    }),
    prisma.post.count({ where }),
  ]);

  return { items, total };
};

// UPDATE
export const publishPost = async (id) => {
  return prisma.post.update({
    where: { id },
    data: { published: true },
  });
};

// DELETE
export const deletePost = async (id) => {
  return prisma.post.delete({ where: { id } });
};

// NATIVE SQL — posts per month (not possible cleanly with ORM)
export const getPostsPerMonth = async () => {
  return prisma.$queryRaw`
    SELECT
      DATE_TRUNC('month', created_at) AS "month",
      COUNT(*)::int AS "postCount"
    FROM "Post"
    WHERE published = true
    GROUP BY DATE_TRUNC('month', created_at)
    ORDER BY "month" DESC;
  `;
};
```

---

#### Step 4: Service (`src/services/postService.js`)

The service applies **business rules**. It calls the repository but never imports `prisma` directly.

```js
import * as postRepository from '../repositories/postRepository.js';
import customError from '../utils/customError.js';

export const createNewPost = async (authorId, payload) => {
  if (!payload.title || payload.title.trim() === '') {
    throw new customError('Post title cannot be empty', 400);
  }

  return postRepository.createPost({
    title: payload.title,
    content: payload.content,
    authorId,
  });
};

export const getPost = async (postId) => {
  const post = await postRepository.findPostById(postId);
  if (!post) throw new customError('Post not found', 404);
  return post;
};

export const listPublishedPosts = async ({ page = 1, limit = 10 }) => {
  const safeLimit = Math.min(Number(limit) || 10, 50);
  const safePage = Math.max(Number(page) || 1, 1);
  const skip = (safePage - 1) * safeLimit;

  const { items, total } = await postRepository.findPublishedPosts({
    skip,
    take: safeLimit,
  });

  return {
    posts: items,
    pagination: {
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    },
  };
};

export const publishPost = async (postId, requesterId) => {
  const post = await postRepository.findPostById(postId);
  if (!post) throw new customError('Post not found', 404);
  if (post.authorId !== requesterId) {
    throw new customError('You are not authorized to publish this post', 403);
  }
  return postRepository.publishPost(postId);
};
```

---

#### Step 5: Controller (`src/controllers/postController.js`)

Controllers stay thin — they extract request data and return responses. In Express 5, `async` errors are automatically forwarded to the global error handler.

```js
import * as postService from '../services/postService.js';

export const createPost = async (req, res) => {
  // req.user.id comes from an auth middleware (not shown here)
  const post = await postService.createNewPost(req.user.id, req.body);
  res.status(201).json({ status: 'success', data: { post } });
};

export const getPost = async (req, res) => {
  const post = await postService.getPost(req.params.id);
  res.status(200).json({ status: 'success', data: { post } });
};

export const listPosts = async (req, res) => {
  const { page, limit } = req.query;
  const result = await postService.listPublishedPosts({ page, limit });
  res.status(200).json({ status: 'success', data: result });
};

export const publishPost = async (req, res) => {
  const post = await postService.publishPost(req.params.id, req.user.id);
  res.status(200).json({ status: 'success', data: { post } });
};
```

---

#### Step 6: Route (`src/routes/postRouter.js`)

```js
import { Router } from 'express';
import * as postController from '../controllers/postController.js';

const router = Router();

router.route('/')
  .get(postController.listPosts)
  .post(postController.createPost);

router.get('/:id', postController.getPost);
router.patch('/:id/publish', postController.publishPost);

export default router;
```

---

#### Step 7: Prisma Error Handling in `src/middlewares/errorHandlingMiddleware.js`

Prisma throws `PrismaClientKnownRequestError` with specific error codes for database constraint failures. Map them into `customError` so clients receive clean HTTP responses instead of raw 500 errors:

```js
import { Prisma } from '@prisma/client';
import customError from '../utils/customError.js';

const globalError = (err, req, res, next) => {
  // Normalize Prisma known errors into customErrors
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      err = new customError('A record with this value already exists', 409);
    } else if (err.code === 'P2025') {
      err = new customError('Record not found', 404);
    } else if (err.code === 'P2003') {
      err = new customError('Related record not found', 400);
    }
  }

  err.statusCode = err.statusCode || 500;
  err.status = err.status || 'error';

  res.status(err.statusCode).json({
    status: err.status,
    message: err.message,
  });
};

export default globalError;
```

Common Prisma error codes:
* **`P2002`** — Unique constraint violation (e.g., duplicate email) → `409 Conflict`
* **`P2025`** — Record to update/delete not found → `404 Not Found`
* **`P2003`** — Foreign key constraint failed (e.g., invalid `authorId`) → `400 Bad Request`

---

## 5. Prisma CLI Commands & `package.json` Scripts

### CLI Command Reference

| Command | What It Does | When to Run |
| :--- | :--- | :--- |
| `npx prisma init` | Scaffolds `prisma/`, `schema.prisma`, `.env`, and `prisma7.config.ts` | **Once** when setting up Prisma in a new project |
| `npx prisma generate` | Reads `schema.prisma` and rebuilds the `@prisma/client` in `node_modules` | After **every** change to `schema.prisma`, or in CI builds |
| `npx prisma migrate dev --name <name>` | Diffs `schema.prisma` vs. the DB, creates a `migration.sql` file, applies it, and runs `generate` | **Local development** when you change `schema.prisma` |
| `npx prisma migrate deploy` | Applies pending `migration.sql` files without creating new ones or prompting | **Production / CI / Staging** deployments |
| `npx prisma studio` | Opens a local web UI at `http://localhost:5555` to browse and edit DB rows | **Local development** for inspecting data |
| `npx prisma db seed` | Runs `prisma/seed.js` to insert initial data into the database | **After migration** in dev or staging |

### `package.json` Scripts

Add these so teammates run one consistent command instead of memorizing flags:

```json
"scripts": {
  "start":           "node src/server.js",
  "dev":             "nodemon src/server.js",
  "prisma:generate": "npx prisma generate",
  "prisma:migrate":  "npx prisma migrate dev",
  "prisma:deploy":   "npx prisma migrate deploy",
  "prisma:studio":   "npx prisma studio",
  "prisma:seed":     "npx prisma db seed"
}
```

| Script | Maps To | Use When |
| :--- | :--- | :--- |
| `npm run dev` | `nodemon src/server.js` | Local development (auto-restarts on file edits) |
| `npm start` | `node src/server.js` | Production / staging (no file watcher) |
| `npm run prisma:generate` | `npx prisma generate` | After pulling schema changes from Git, or in CI build steps |
| `npm run prisma:migrate` | `npx prisma migrate dev` | **Dev only** — when you edit `schema.prisma` |
| `npm run prisma:deploy` | `npx prisma migrate deploy` | **Production / CI** — applies pending migrations safely |
| `npm run prisma:studio` | `npx prisma studio` | Dev only — visual database browser |
| `npm run prisma:seed` | `npx prisma db seed` | Dev / staging — populate initial data |

> **Important:** Never run `prisma:migrate` (migrate dev) in production. It prompts interactively, creates new migration files, and can reset data. Always use `prisma:deploy` in production.

---

## 6. Migrations vs. Seeds vs. Repositories vs. Schema

In a traditional backend, you might see separate `src/migrations/`, `src/models/`, and `src/repositories/` folders. With Prisma, understanding how these map is essential to avoid overlap or confusion.

| Concept | Location | Who Creates It | What It Does |
| :--- | :--- | :--- | :--- |
| **Schema** | `prisma/schema.prisma` | Developers (you) | Defines the **current structure** of all tables, columns, types, relations, and constraints. The single source of truth. |
| **Migrations** | `prisma/migrations/` | Prisma CLI (`migrate dev`) | Records the **history** of every structural change as plain SQL. Applied in order to get any database to the current schema state. |
| **Seeds** | `prisma/seed.js` | Developers (you) | Inserts **initial data** (e.g., categories, admin users) into the database. Run manually — not part of migrations. |
| **Repositories** | `src/repositories/` | Developers (you) | The **only code that queries the database**. Uses `prisma.*` methods and `prisma.$queryRaw` to read and write data for the services layer. |

---

### Deep Dive

#### 1. Schema (`prisma/schema.prisma`) — Your Data Contract
Think of it as the **blueprint for your database**. It describes structure, never behavior.
* Contains `generator client`, `datasource db`, `model` blocks, and `enum` blocks.
* Does **not** execute queries and does **not** hold business logic.
* When you run `npx prisma generate`, Prisma reads this file and builds model methods (`prisma.user`, `prisma.post`) inside `@prisma/client`.

#### 2. Migrations (`prisma/migrations/`) — Your Schema History
Think of migrations as **Git commits for your database structure**.
* Each migration is a timestamped folder containing a `migration.sql` file.
* Example: adding a `bio` column to `User`:
  ```sh
  # 1. Add `bio String?` to the User model in schema.prisma
  # 2. Run:
  npx prisma migrate dev --name add_user_bio
  ```
  Prisma generates:
  ```text
  prisma/migrations/
  └── 20261128120000_add_user_bio/
      └── migration.sql   # ALTER TABLE "User" ADD COLUMN "bio" TEXT;
  ```
* **Always commit `prisma/migrations/` to Git.** This is how teammates and production servers catch up.
* **Never edit a migration file that has already been applied** to any database.
* In production, use `npx prisma migrate deploy` — it reads which migrations are already applied from the `_prisma_migrations` table and runs only the new ones.

#### 3. Seeds (`prisma/seed.js`) — Initial Data
Seeds are plain JavaScript files that insert starting data. They are **separate from migrations** because:
* Migrations describe structure (DDL); seeds insert data (DML).
* You may want to re-run seeds in development without recreating your schema.

Configure the seed runner in `package.json`:
```json
"prisma": {
  "seed": "node prisma/seed.js"
}
```

Example `prisma/seed.js`:
```js
import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function main() {
  await prisma.user.upsert({
    where: { email: 'admin@example.com' },
    update: {},
    create: {
      name: 'Admin User',
      email: 'admin@example.com',
    },
  });

  console.log('Database seeded successfully');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
```

Run it with:
```sh
npx prisma db seed
```

#### 4. Repositories (`src/repositories/`) — Your Query Layer
While `schema.prisma` says *what the tables look like*, repositories say *how the application reads and writes them*.

* `schema.prisma` says: *"A `Post` has a `title`, a `published` flag, and belongs to a `User`."*
* `postRepository.js` says: *"Give me page 2 of published posts, ordered by newest first, with the author's name."*

**Why isolate all Prisma calls in the repository?**
If you later need to swap a slow ORM query for a raw `$queryRaw` query for performance, you change **one function in one file** — zero changes in services, controllers, or routes.
