import express from 'express';
import health from './routes/health';
import { v1 } from './routes/v1';
import { rateLimit } from './middleware/limit';

const app = express();
app.use(express.json());
app.use('/v1', rateLimit('api', 100, 60), v1);
app.use(health);

// Reads a setting; not a route.
const port = app.get('port');
app.listen(port ?? 3000);

export default app;
