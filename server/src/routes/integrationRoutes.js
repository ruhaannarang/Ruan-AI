import { Router } from 'express';
import {
  listIntegrations,
  startGoogleConnect,
  handleGoogleCallback,
  exchangeGoogleCode,
  connectProvider,
  disconnectProvider
} from '../controllers/integrationController.js';
import { requireAuth } from '../middleware/authMiddleware.js';

const router = Router();

router.get('/', requireAuth, listIntegrations);
router.get('/google/connect', requireAuth, startGoogleConnect);
router.get('/google/callback', handleGoogleCallback);
router.post('/google/exchange', requireAuth, exchangeGoogleCode);
router.post('/:provider/connect', requireAuth, connectProvider);
router.delete('/:provider', requireAuth, disconnectProvider);

export default router;

