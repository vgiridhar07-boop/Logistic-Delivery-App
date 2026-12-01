import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { appDb } from '../db/database.js';
import { SESSION_COOKIE_NAME, csrfProtectionMiddleware, parseCookies } from './cookies.js';

export function authenticateUser(req, res, next) {
  const authHeader = req.headers.authorization;
  let token = null;
  let authSource = null;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
    authSource = 'bearer';
  } else {
    const cookies = parseCookies(req);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      authSource = 'cookie';
    }
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'AUTHENTICATION_REQUIRED',
      error: 'Authentication Required: Missing active session cookie or Bearer token',
    });
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);

    // Verify session status and active user status in database
    const session = appDb.queryOne(
      `SELECT s.is_revoked, u.name, u.phone, u.is_active
       FROM user_sessions s
       LEFT JOIN users u ON s.user_id = u.id
       WHERE s.session_id = ?`,
      [decoded.sessionId]
    );

    if (!session || session.is_revoked === 1 || session.is_active === 0) {
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        error: 'Session Terminated: This device session has been revoked or expired',
      });
    }

    // Update last active time
    appDb.execute(
      'UPDATE user_sessions SET last_active_time = CURRENT_TIMESTAMP WHERE session_id = ?',
      [decoded.sessionId]
    );

    req.user = {
      id: decoded.userId,
      role: decoded.role,
      email: decoded.email,
      name: session.name || '',
      phone: session.phone || '',
    };
    req.sessionId = decoded.sessionId;
    req.authSource = authSource;

    return csrfProtectionMiddleware(req, res, next);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_EXPIRED',
        error: 'Token Expired: Please refresh your authentication session',
      });
    }
    return res.status(401).json({
      success: false,
      code: 'INVALID_TOKEN',
      error: 'Invalid Authentication Token',
    });
  }
}

export function requireRole(allowedRoles = []) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: This resource requires one of [${allowedRoles.join(', ')}] roles`,
      });
    }
    next();
  };
}

export const authenticateToken = authenticateUser;

