import express from 'express';
import { validate } from '../middleware/limit';

export const authRouter = express.Router();

authRouter.post(
  '/login',
  validate('login'),
  async (_req, res) => {
    res.json({ token: 'x' });
  },
);

authRouter
  .route('/session')
  .get((_req, res) => res.json({}))
  .delete((_req, res) => res.status(204).end());
