const router = require('express').Router();
const db = require('../db');
const { ah, auth } = require('../middleware');

router.use(auth);

router.get('/', ah(async (req, res) => {
  const unread = req.query.unread === 'true';
  const rows = (await db.query(
    `SELECT id, type, title, body, link, read, created_at FROM notifications
     WHERE user_id=$1 ${unread ? 'AND read=false' : ''} ORDER BY id DESC LIMIT 50`, [req.user.id])).rows;
  const count = (await db.query('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id=$1 AND read=false', [req.user.id])).rows[0].n;
  res.json({ unread: count, items: rows });
}));

router.post('/read-all', ah(async (req, res) => {
  await db.query('UPDATE notifications SET read=true WHERE user_id=$1', [req.user.id]);
  res.json({ message: 'All marked as read' });
}));

router.post('/:id/read', ah(async (req, res) => {
  await db.query('UPDATE notifications SET read=true WHERE id=$1 AND user_id=$2', [Number(req.params.id), req.user.id]);
  res.json({ message: 'Marked as read' });
}));

module.exports = router;
