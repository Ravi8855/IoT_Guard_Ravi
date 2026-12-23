import { Router } from 'express';
import { getDeviceById, listDevices } from '../controllers/device.controller.js';

const router = Router();

router.get('/', listDevices);
router.get('/:deviceId', getDeviceById);

export default router;
