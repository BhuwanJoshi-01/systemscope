const Koa = require('koa');
const Router = require('@koa/router');

const app = new Koa();
const router = new Router({ prefix: '/v2' });

router.get('/items/:id', (ctx) => {
  ctx.body = { id: ctx.params.id };
});
router.post('/items', (ctx) => {
  ctx.status = 201;
});

app.use(router.routes());
app.listen(3000);
