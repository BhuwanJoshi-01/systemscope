import { Router } from 'express';

// Never mounted: the scan still reports it, as inferred.
export const admin = Router();
admin.get('/stats', (_req, res) => res.json({}));

const base = process.env.BASE ?? '/x';
const app = Router();
app.use(base, admin);
