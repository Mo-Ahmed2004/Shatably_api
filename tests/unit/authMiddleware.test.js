import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { verifyAuth, allowedTo } from '../../src/middlewares/authMiddleware.js';
import validate from '../../src/middlewares/validatorMiddleware.js';
import { signAccessToken } from '../../src/utils/token.js';
import { ValidationError } from '../../src/utils/customError.js';

describe('auth & validation middlewares', () => {
  beforeEach(() => {
    process.env.JWT_ACCESS_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
    process.env.JWT_ACCESS_EXPIRES_IN = '15m';
  });

  describe('verifyAuth', () => {
    it('passes 401 AppError when accessToken cookie is missing', () => {
      const req = { cookies: {} };
      let err;
      verifyAuth(req, {}, (e) => {
        err = e;
      });

      assert.equal(err.statusCode, 401);
      assert.equal(err.message, 'Authentication required');
    });

    it('passes 401 AppError when accessToken cookie is invalid', () => {
      const req = { cookies: { accessToken: 'invalid.jwt.token' } };
      let err;
      verifyAuth(req, {}, (e) => {
        err = e;
      });

      assert.equal(err.statusCode, 401);
      assert.equal(err.message, 'Invalid or expired access token');
    });

    it('attaches req.user and calls next() on valid accessToken cookie', () => {
      const token = signAccessToken({ sub: 'u-1', role: 'client' });
      const req = { cookies: { accessToken: token } };
      let err;
      verifyAuth(req, {}, (e) => {
        err = e;
      });

      assert.equal(err, undefined);
      assert.deepEqual(req.user, { u_id: 'u-1', role: 'client' });
    });
  });

  describe('allowedTo', () => {
    it('passes 401 when req.user is missing', () => {
      let err;
      allowedTo('admin')({}, {}, (e) => {
        err = e;
      });
      assert.equal(err.statusCode, 401);
    });

    it('passes 403 when user role is not allowed', () => {
      let err;
      allowedTo('admin', 'provider')({ user: { u_id: 'u-1', role: 'client' } }, {}, (e) => {
        err = e;
      });
      assert.equal(err.statusCode, 403);
    });

    it('calls next() with no error when user role is allowed', () => {
      let err = 'not-called';
      allowedTo('client', 'provider')({ user: { u_id: 'u-1', role: 'provider' } }, {}, (e) => {
        err = e;
      });
      assert.equal(err, undefined);
    });
  });

  describe('validate', () => {
    it('transforms body, params, and read-only Express 5 query properties', async () => {
      const middleware = validate({
        params: z.object({ id: z.string().regex(/^\d+$/).transform(Number) }),
        query: z.object({ page: z.coerce.number().default(1) }),
        body: z.object({ name: z.string().trim() }),
      });

      const req = {
        params: { id: '42' },
        body: { name: '  Shatably  ' },
      };
      // Simulate Express 5 read-only req.query getter
      Object.defineProperty(req, 'query', {
        get() {
          return { page: '3' };
        },
        configurable: true,
      });

      let err = 'not-called';
      await middleware(req, {}, (e) => {
        err = e;
      });

      assert.equal(err, undefined);
      assert.equal(req.params.id, 42);
      assert.equal(req.query.page, 3);
      assert.equal(req.body.name, 'Shatably');
    });

    it('forwards ValidationError with aggregated fieldErrors on failure', async () => {
      const middleware = validate({
        body: z.object({
          email: z.string().email('Bad email'),
          age: z.number().min(18, 'Must be 18+'),
        }),
      });

      const req = { body: { email: 'nope', age: 12 } };
      let err;
      await middleware(req, {}, (e) => {
        err = e;
      });

      assert.ok(err instanceof ValidationError);
      assert.equal(err.statusCode, 400);
      assert.equal(err.fieldErrors.length, 2);
      assert.deepEqual(
        err.fieldErrors.map((f) => f.field),
        ['email', 'age']
      );
    });
  });
});
