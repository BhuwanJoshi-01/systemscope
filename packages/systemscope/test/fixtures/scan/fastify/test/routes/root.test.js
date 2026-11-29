import Fastify from 'fastify';

const app = Fastify();
app.get('/only-in-tests', async () => ({}));
