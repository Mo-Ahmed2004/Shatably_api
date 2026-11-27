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