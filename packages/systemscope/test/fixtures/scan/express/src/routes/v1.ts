import { Router } from 'express';
import { rateLimit } from '../middleware/limit';
import { authRouter } from './auth';
import usersRouter from './users.js';

export const v1 = Router();

v1.use('/auth', rateLimit('auth', 20, 60), authRouter);
v1.use(['/users', '/members'], usersRouter);
