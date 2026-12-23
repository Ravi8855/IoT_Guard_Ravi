import { Router } from 'express';
import { fetchSensorHistory, ingestSensors } from '../controllers/sensor.controller.js';
import { validateIngestPayload } from '../middleware/validate.js';

const router = Router();

router.post('/ingest', validateIngestPayload, ingestSensors);
router.get('/:deviceId/history', fetchSensorHistory);

export default router;
