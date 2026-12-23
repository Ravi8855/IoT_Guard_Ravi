import { Router } from 'express';
import { getPrediction } from '../controllers/prediction.controller.js';

const router = Router();

router.get('/:deviceId', getPrediction);

export default router;
