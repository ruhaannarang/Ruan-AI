import { Router } from 'express';
import { decideAction, getActionHistory, getActionCapabilities } from '../controllers/actionController.js';
import { requireAuth } from '../middleware/authMiddleware.js';

const router = Router();

router.post('/:actionId/decide', requireAuth, decideAction);
router.get('/history', requireAuth, getActionHistory);
router.get('/capabilities', requireAuth, getActionCapabilities);

export default router;

