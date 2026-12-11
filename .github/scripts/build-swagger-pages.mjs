import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import swaggerJsdoc from 'swagger-jsdoc';
import { swaggerOptions } from '../../src/config/Swagger.js';

const outDir = path.resolve(process.argv[2] || path.join(process.cwd(), 'dist', 'docs'));
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Build and strictly validate the merged OpenAPI specification
const spec = swaggerJsdoc({ ...swaggerOptions, failOnErrors: true });
const pathCount = Object.keys(spec.paths || {}).length;
if (pathCount === 0) {
  throw new Error('No OpenAPI paths found in docs/yaml/**/*.yaml — refusing to publish empty Swagger UI.');
}

fs.writeFileSync(path.join(outDir, 'openapi.json'), `${JSON.stringify(spec, null, 2)}\n`);

// 2. Locate swagger-ui-dist via swagger-ui-express (works regardless of npm hoisting)
const require = createRequire(import.meta.url);
const swaggerUiExpressDir = path.dirname(require.resolve('swagger-ui-express/package.json'));
const swaggerDistRequire = createRequire(path.join(swaggerUiExpressDir, 'package.json'));
const getAbsoluteSwaggerFsPath = swaggerDistRequire('swagger-ui-dist/absolute-path');
const distDir = getAbsoluteSwaggerFsPath();

const staticAssets = [
  'index.html',
  'index.css',
  'swagger-ui.css',
  'swagger-ui-bundle.js',
  'swagger-ui-standalone-preset.js',
  'favicon-16x16.png',
  'favicon-32x32.png',
  'oauth2-redirect.html',
];

for (const file of staticAssets) {
  fs.copyFileSync(path.join(distDir, file), path.join(outDir, file));
}

// 3. Point Swagger UI at the relative ./openapi.json and customize title
const indexPath = path.join(outDir, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8').replace('<title>Swagger UI</title>', '<title>Shatably API Docs</title>');
fs.writeFileSync(indexPath, html);

const initializerJs = `window.onload = function () {
  window.ui = SwaggerUIBundle({
    url: "./openapi.json",
    dom_id: "#swagger-ui",
    deepLinking: true,
    persistAuthorization: true,
    presets: [
      SwaggerUIBundle.presets.apis,
      SwaggerUIStandalonePreset
    ],
    plugins: [
      SwaggerUIBundle.plugins.DownloadUrl
    ],
    layout: "StandaloneLayout"
  });
};
`;

fs.writeFileSync(path.join(outDir, 'swagger-initializer.js'), initializerJs);
fs.writeFileSync(path.join(outDir, '.nojekyll'), '');

console.log(`Built static Swagger UI (${pathCount} documented paths) in ${outDir}`);
