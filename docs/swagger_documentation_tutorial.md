# Swagger and OpenAPI Documentation Tutorial

This tutorial explains how Swagger UI and OpenAPI work, how the documentation fits the PERN backend's MVC-style layers, how to install and configure the libraries, and how to document an endpoint in a separate YAML file.

## 1. How it works in this MVC-style PERN backend

**OpenAPI** is a standard format for describing an HTTP API. It records what an endpoint does, how to call it, which inputs it accepts, and what responses it can return. **Swagger UI** is a browser interface that reads an OpenAPI document and displays it as an interactive API reference. It can also send requests to the running API through **Try it out**.

The documentation flow has three parts:

1. The API contract is described: paths, HTTP methods, parameters, request bodies, response schemas, status codes, and security requirements.
2. `swagger-jsdoc` reads the configured YAML files and combines their OpenAPI fragments with shared API metadata.
3. `swagger-ui-express` serves Swagger UI from the Express app and provides it with the generated document.

In this PERN project, Swagger documents the Express API. It does not document React pages or PostgreSQL internals. The API uses MVC-style layers: routes define HTTP method and URL, controllers handle HTTP requests and responses, services implement application behavior, and repositories/models access PostgreSQL. The OpenAPI YAML describes the public HTTP contract implemented by those layers.

For example, the API may expose `GET /api/projects/:id` in Express. In OpenAPI, the parameter is written with braces as `GET /api/projects/{id}`. The YAML describes the path, the required `id` parameter, and the possible `200` and `404` responses. The route and controller implement that behavior; Swagger UI presents the YAML description to API users.

Swagger does not inspect Express route handlers and infer all of this information. A route can work at runtime and still be absent from the documentation unless its OpenAPI operation is included in one of the configured YAML files.

## 2. Install the libraries and understand their roles

From the repository root, install the two documentation libraries:

```sh
npm install swagger-jsdoc swagger-ui-express
```

This command adds both packages to `package.json` and updates `package-lock.json`, allowing the dependencies to be installed consistently in other environments. They are runtime dependencies because the server uses them to build and serve the API documentation.

- **`swagger-jsdoc`** reads OpenAPI fragments from the configured YAML files and combines them with shared metadata such as the API title and server URL.
- **`swagger-ui-express`** serves the Swagger UI page through Express and connects the page to the generated OpenAPI document.

These libraries have separate responsibilities: `swagger-jsdoc` creates the document, while `swagger-ui-express` displays it. Neither library creates the application's API routes.

## 3. Use Swagger through the MVC-style Express layers

The example below documents a project lookup. It keeps the route, request handling, business logic, and API description in their appropriate places:

```text
src/
  config/
    Swagger.js             # OpenAPI metadata and YAML file patterns
  routes/
    projectRoutes.js      # HTTP method and route URL
  controllers/
    projectController.js  # HTTP request and response handling
  services/
    projectService.js     # Application behavior
  repositories/
    projectRepository.js  # Database access
docs/
  yaml/
    projects.yaml         # OpenAPI paths and response schemas
```

The route connects an HTTP request to a controller. The controller delegates application work to a service, which can use a repository or model to read PostgreSQL data. The YAML file documents the public endpoint contract. `Swagger.js` belongs in `config/` because it assembles and configures the OpenAPI document and tells the generator where to find its inputs. It is application configuration, rather than a reusable helper function for `utils/`.

### Configure the document

Create `src/config/Swagger.js`:

```js
import swaggerJsdoc from 'swagger-jsdoc';

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Shatably API',
      version: '1.0.0',
      description: 'HTTP API for the Shatably backend.',
    },
    servers: [{ url: 'http://localhost:3000' }],
  },
  apis: ['./docs/yaml/**/*.yaml'],
};

const openApiSpecification = swaggerJsdoc(options);

export default openApiSpecification;
```

The `definition` object provides information shared by the whole document: the OpenAPI format version, the API's display name and version, its description, and the base URL used by Swagger UI. The `apis` glob tells `swagger-jsdoc` to read YAML files below `docs/yaml/`. That pattern is relative to the process working directory; the repository's npm scripts start from the project root. `swaggerJsdoc(options)` combines the metadata and YAML input into the JavaScript object passed to Swagger UI. Use the correct server URL for the environment where the API will be tried.

### Define the route

In `src/routes/projectRoutes.js`, define the route and delegate to its controller:

```js
import { Router } from 'express';
import projectController from '../controllers/projectController.js';

const router = Router();

router.get('/:id', projectController.getById);

export default router;
```

`Router()` creates an Express router for related endpoints. `router.get('/:id', ...)` defines a GET route with an `id` parameter and delegates request handling to the controller. When this router is mounted at `/api/projects`, the full endpoint is `GET /api/projects/:id`. The route contains no documentation annotation because the OpenAPI description is kept separately in YAML.

### Handle the request in the controller and service

The controller translates the HTTP request into a service call and sends an HTTP response:

```js
import projectService from '../services/projectService.js';

const getById = async (req, res, next) => {
  try {
    const project = await projectService.getById(Number(req.params.id));
    if (!project) {
      return res.status(404).json({ message: 'Project not found' });
    }
    return res.status(200).json(project);
  } catch (error) {
    return next(error);
  }
};

export default { getById };
```

`req.params.id` comes from the route's `:id` parameter. The controller converts it to a number and asks the service to find the project. If no project is found, it returns a `404`; otherwise, it returns the project as JSON with status `200`. Passing errors to `next` lets the app's error middleware handle them. In the actual application, follow the project's controller conventions and validation rules.

The service contains the application-level operation and delegates database access to the repository:

```js
import projectRepository from '../repositories/projectRepository.js';

const getById = async (id) => projectRepository.findById(id);

export default { getById };
```

This example passes the identifier to a repository method and returns its result. The service does not know about Express request or response objects. Replace `findById` with the method implemented by the project's repository.

### Describe the endpoint in a separate YAML file

Create `docs/yaml/projects.yaml`:

```yaml
paths:
  /api/projects/{id}:
    get:
      tags: [Projects]
      summary: Get a project by ID
      description: Returns one project when it exists.
      parameters:
        - in: path
          name: id
          required: true
          description: Project identifier
          schema:
            type: integer
      responses:
        '200':
          description: Project found
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Project'
        '404':
          description: Project not found

components:
  schemas:
    Project:
      type: object
      required: [id, name]
      properties:
        id:
          type: integer
        name:
          type: string
```

The `paths` section describes the HTTP operation. OpenAPI uses `{id}` to represent the same parameter that Express writes as `:id`. The `parameters` section declares that the path value is required and numeric. The `responses` section documents the expected success and not-found results, and the `Project` schema defines the JSON fields returned on success. The `$ref` points the `200` response to that reusable schema. Keep the YAML path, schemas, and responses aligned with the route and controller; YAML describes the endpoint but does not create it.

### Mount Swagger UI and the router

In `src/app.js`, import Swagger UI, the generated document, and the project router. Mount them before the catch-all 404 handler:

```js
import swaggerUi from 'swagger-ui-express';
import openApiSpecification from './config/Swagger.js';
import projectRoutes from './routes/projectRoutes.js';

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(openApiSpecification));
app.use('/api/projects', projectRoutes);

// Register the catch-all 404 handler after these mounts.
```

`swaggerUi.serve` provides the static files needed by the documentation page. `swaggerUi.setup(openApiSpecification)` gives the UI the document created from the YAML files. The documentation page is available at `http://localhost:3000/api-docs`. Mounting `projectRoutes` at `/api/projects` makes its `/:id` endpoint available at `/api/projects/:id`. Both mounts must come before the catch-all 404 handler so Express can reach them.

### Adding more endpoints

For each new endpoint, add its OpenAPI operation to a YAML file under `docs/yaml/`. The `apis` pattern includes those files, so `swagger-jsdoc` collects the operation when the application starts and Swagger UI displays it. A route without a matching YAML operation will still work, but it will not appear in the documentation. Update the YAML when the route path, parameters, request body, response schema, status codes, or authentication requirements change.

## Good documentation habits

- Document expected success and error status codes.
- Describe path, query, header, and body parameters, including which are required.
- Use reusable schemas for request and response bodies.
- Document authentication requirements without including real credentials or tokens.
- Keep the OpenAPI `info.version` meaningful; it describes the documented API version and is not automatically tied to the npm package version.
- Protect the documentation endpoints in environments where the API schema should not be public.

## References

- [swagger-jsdoc documentation](https://github.com/Surnet/swagger-jsdoc)
- [swagger-ui-express documentation](https://github.com/scottie1984/swagger-ui-express)
