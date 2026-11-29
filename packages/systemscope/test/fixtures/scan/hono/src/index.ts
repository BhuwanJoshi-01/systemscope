import { Hono } from 'hono';
import { books } from './books';

const app = new Hono().basePath('/api');

app.get('/', (c) => c.text('hello'));
app.route('/books', books);

export default app;
