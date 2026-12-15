import swaggerJsdoc from 'swagger-jsdoc';

const serverUrl =
  process.env.SERVER_URL ||
  (process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : `http://localhost:${Number(process.env.PORT) || 3000}`);

export const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Shatably API',
      version: '1.0.0',
      description: 'HTTP API for the Shatably backend.',
    },
    servers: [{ url: serverUrl }],
  },
  apis: ['./docs/yaml/**/*.yaml'],
  failOnErrors: true,
};

const openApiSpecification = swaggerJsdoc(swaggerOptions);

export default openApiSpecification;