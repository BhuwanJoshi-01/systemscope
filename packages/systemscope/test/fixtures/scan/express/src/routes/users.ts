const { Router } = require('express');

const router = Router({ mergeParams: true });

router.get('/', list);
router.get('/:id(\\d+)', show);
router.patch(`/:id`, update);
router.all('/:id/files/*', files);

function list() {}
function show() {}
function update() {}
function files() {}

module.exports = router;
