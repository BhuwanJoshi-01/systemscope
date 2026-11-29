import { Hono } from 'hono';

export const books = new Hono();

books.get('/:id', (c) => c.json({ id: c.req.param('id') }));
books.post('/', async (c) => c.json(await c.req.json(), 201));
