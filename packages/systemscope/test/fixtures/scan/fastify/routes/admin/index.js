import { adminRoutes } from '../../lib/admin-routes.js';

export default async function (fastify) {
  fastify.register(adminRoutes, { prefix: '/v1' });
  fastify.register(
    async (instance) => {
      instance.delete('/cache', async () => ({}));
    },
    { prefix: '/maintenance' },
  );
  fastify.register(import('../../lib/reports.js'), { prefix: process.env.REPORTS_PREFIX });
}
