import fs from 'node:fs';
import path from 'node:path';
import swaggerJsdoc from 'swagger-jsdoc';
import { swaggerOptions } from '../../src/config/Swagger.js';

const outputPath = process.argv[2] || path.join(process.cwd(), 'endpoints.json');
fs.mkdirSync(path.dirname(outputPath), { recursive: true });

const spec = swaggerJsdoc({ ...swaggerOptions, failOnErrors: true });
const httpMethods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];
const endpoints = [];

for (const [routePath, pathItem] of Object.entries(spec.paths || {})) {
  for (const method of httpMethods) {
    const op = pathItem?.[method];
    if (!op) continue;
    endpoints.push({
      method: method.toUpperCase(),
      path: routePath,
      tags: Array.isArray(op.tags) && op.tags.length > 0 ? op.tags.join(', ') : 'General',
      summary: op.summary || '',
    });
  }
}

fs.writeFileSync(
  outputPath,
  JSON.stringify({ openapi: spec.openapi, version: spec.info?.version || '1.0.0', endpoints }, null, 2)
);
