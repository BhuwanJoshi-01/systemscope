import express from 'express';

const app = express();
const api = express.Router();

api.get('/products', (req, res) => res.json([]));
api.get('/products/:id', (req, res) => res.json({}));
api.post('/orders', (req, res) => res.status(201).json({}));
api.delete('/orders/:id', (req, res) => res.status(204).end());
api.get('/search', (req, res) => res.json([]));
api.get('/me', (req, res) => res.json({}));
api.put('/me', (req, res) => res.json({}));
api.get('/events', (req, res) => res.end());

app.use('/api', api);
app.listen(3000);
