import { getDashboardStats } from '../services/dashboard.service.js';

export async function fetchDashboardStats(_req, res, next) {
  try {
    const stats = await getDashboardStats();
    return res.status(200).json(stats);
  } catch (err) {
    return next(err);
  }
}
