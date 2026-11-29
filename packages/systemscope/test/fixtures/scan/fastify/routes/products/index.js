export default async function (fastify, opts) {
  fastify.get('/', async () => []);
  fastify.get('/:id', { schema: { params: { type: 'object' } } }, async () => ({}));
  fastify.route({
    method: ['PUT', 'PATCH'],
    url: '/:id',
    handler: async () => ({}),
  });
}
