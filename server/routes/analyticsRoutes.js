import express from 'express';
import { authenticateUser, requireRole } from '../middleware/authenticate.js';
import { AnalyticsService } from '../services/analyticsService.js';

export const analyticsRouter = express.Router();

/**
 * Protected Admin Analytics Dashboard API
 * Requires authenticated user with 'admin' role
 */
analyticsRouter.get('/summary', authenticateUser, requireRole(['admin']), (req, res) => {
  try {
    const summary = AnalyticsService.getTelemetrySummary();
    res.json({
      success: true,
      data: summary,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
