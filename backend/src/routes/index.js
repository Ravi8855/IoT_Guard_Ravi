import { Router } from 'express';
import alertRoutes from './alert.routes.js';
import dashboardRoutes from './dashboard.routes.js';
import deviceRoutes from './device.routes.js';
import healthRoutes from './health.routes.js';
import predictionRoutes from './prediction.routes.js';
import sensorRoutes from './sensor.routes.js';

const router = Router();

router.use('/health', healthRoutes);
router.use('/sensors', sensorRoutes);
router.use('/devices', deviceRoutes);
router.use('/predict', predictionRoutes);
router.use('/alerts', alertRoutes);
router.use('/dashboard', dashboardRoutes);

export default router;
