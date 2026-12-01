import express from 'express';
import { authenticateUser } from '../middleware/authenticate.js';
import { AuthService } from '../services/authService.js';
import { NotificationService } from '../services/notificationService.js';

export const sessionRouter = express.Router();

sessionRouter.use(authenticateUser);

/**
 * List all active and historical sessions for authenticated user
 */
sessionRouter.get('/', (req, res) => {
  try {
    const sessions = AuthService.getUserSessions(req.user.id);
    const formatted = sessions.map((s) => ({
      ...s,
      isCurrent: s.session_id === req.sessionId,
    }));

    res.json({
      success: true,
      currentSessionId: req.sessionId,
      count: formatted.length,
      data: formatted,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Remotely revoke a specific session
 */
sessionRouter.post('/:sessionId/revoke', (req, res) => {
  try {
    const { sessionId } = req.params;
    const revoked = AuthService.revokeSession(sessionId, req.user.id);

    if (!revoked) {
      return res.status(404).json({
        success: false,
        error: 'Session not found or already revoked',
      });
    }

    res.json({
      success: true,
      message: 'Device session has been successfully revoked',
      sessionId,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Sign out of all other devices at once
 */
sessionRouter.post('/revoke-others', (req, res) => {
  try {
    const count = AuthService.revokeAllOtherSessions(req.sessionId, req.user.id);
    res.json({
      success: true,
      message: `Signed out of ${count} other device(s)`,
      revokedCount: count,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * Get in-app security alerts for this user
 */
sessionRouter.get('/security-alerts', (req, res) => {
  try {
    const alerts = NotificationService.getUserSecurityAlerts(req.user.id);
    res.json({
      success: true,
      count: alerts.length,
      data: alerts,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
