import { Router } from 'express';
import { fetchDashboardStats } from '../controllers/dashboard.controller.js';

const router = Router();

router.get('/stats', fetchDashboardStats);

export default router;
