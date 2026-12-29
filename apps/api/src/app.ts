import { randomUUID } from 'node:crypto';
import type { PlatformDatabase } from '@memeify/database';
import Fastify, { LogController, type FastifyServerOptions } from 'fastify';
import { HttpError } from './identity.js';

interface AppOptions {
  database: PlatformDatabase;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: boolean;
}

export function buildApi({ database, logger = false, trustProxy = false }: AppOptions) {
  const app = Fastify({
    logger,
    logController: new LogController({ disableRequestLogging: request => request.url.startsWith('/api/neon-auth/') }),
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    bodyLimit: 64 * 1024,
    requestTimeout: 10_000,
    return503OnClosing: true,
    trustProxy: trustProxy ? (_address: string, hop: number) => hop === 0 : false,
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
  });
  app.addHook('onClose', async () => database.close());

  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send({ code: 'NOT_FOUND', message: 'Route not found.', requestId: request.id });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      void reply.code(error.statusCode).send({ error: error.message, requestId: request.id });
      return;
    }
    const reportedStatus = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined;
    const status = typeof reportedStatus === 'number' && reportedStatus >= 400 && reportedStatus < 500 ? reportedStatus : 500;
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    if (status >= 500) request.log.error({ errorCode: code }, 'Request failed');
    void reply.code(status).send({
      code: status >= 500 ? 'INTERNAL_ERROR' : code ?? 'BAD_REQUEST',
      message: status >= 500 ? 'The request could not be completed.' : 'Invalid request.',
      requestId: request.id,
    });
  });

  app.get('/health/live', async () => ({ status: 'ok' }));

  app.get('/health/ready', async (request, reply) => {
    try {
      await database.ready();
    } catch {
      request.log.warn({ dependency: 'postgres' }, 'Readiness check failed');
      return reply.code(503).send({ status: 'unavailable', database: 'unavailable' });
    }
    return { status: 'ok', database: 'ok' };
  });

  app.get('/api/v1/categories', async (request, reply) => {
    try {
      return { items: await database.listCategories() };
    } catch {
      request.log.warn({ dependency: 'postgres' }, 'Category query failed');
      return reply.code(503).send({
        code: 'DATABASE_UNAVAILABLE',
        message: 'Categories are temporarily unavailable.',
        requestId: request.id,
      });
    }
  });

  return app;
}
