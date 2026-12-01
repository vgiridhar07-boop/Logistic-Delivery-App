import crypto from 'node:crypto';
import { appDb } from '../db/database.js';

export class NotificationService {
  /**
   * Check if a device or location is new for the user, and trigger alerts
   */
  static async checkAndNotifyNewDevice(user, newSession) {
    // Query historical active or past sessions for this user (excluding this newly created session)
    const priorSessions = appDb.query(
      'SELECT device_type, os_name, ip_address, location_summary FROM user_sessions WHERE user_id = ? AND session_id != ?',
      [user.id, newSession.session_id]
    );

    const isNewUser = priorSessions.length === 0;
    if (isNewUser) {
      // First login; log initial audit record
      this.logSecurityAudit(user.id, 'FIRST_LOGIN', newSession, 'First session registered on account');
      return { isAlert: false };
    }

    const knownDeviceTypes = new Set(priorSessions.map((s) => s.device_type));
    const knownIps = new Set(priorSessions.map((s) => s.ip_address));

    const isNewDeviceType = !knownDeviceTypes.has(newSession.device_type);
    const isNewLocation = !knownIps.has(newSession.ip_address);

    if (isNewDeviceType || isNewLocation) {
      const alertReasons = [];
      if (isNewDeviceType) alertReasons.push(`New device type: ${newSession.device_type} (${newSession.os_name})`);
      if (isNewLocation) alertReasons.push(`Unrecognized IP / location: ${newSession.ip_address}`);

      const alertDetails = alertReasons.join(' | ');

      // 1. Record security audit log
      this.logSecurityAudit(user.id, 'NEW_DEVICE_LOGIN_ALERT', newSession, alertDetails);

      // 2. Dispatch simulated high-priority email notification
      const emailContent = {
        to: user.email,
        subject: 'Security Alert: New Sign-In Detected on Your Goods Transportation Account',
        timestamp: new Date().toISOString(),
        details: {
          deviceType: newSession.device_type,
          os: newSession.os_name,
          client: newSession.client_name,
          ip: newSession.ip_address,
          location: newSession.location_summary,
        },
      };

      console.warn(`[SECURITY ALERT DISPATCHED TO ${user.email}]:`, JSON.stringify(emailContent, null, 2));

      return {
        isAlert: true,
        alertDetails,
        emailDispatched: true,
      };
    }

    return { isAlert: false };
  }

  /**
   * Record security action in audit logs
   */
  static logSecurityAudit(userId, action, sessionMeta, details) {
    const id = `audit-${crypto.randomUUID()}`;
    appDb.execute(
      `INSERT INTO security_audit_logs (id, user_id, action, ip_address, device_type, details)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        action,
        sessionMeta.ip_address || '127.0.0.1',
        sessionMeta.device_type || 'unknown',
        details || '',
      ]
    );
  }

  /**
   * Get recent security notifications for a user
   */
  static getUserSecurityAlerts(userId) {
    return appDb.query(
      `SELECT * FROM security_audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
      [userId]
    );
  }
}
