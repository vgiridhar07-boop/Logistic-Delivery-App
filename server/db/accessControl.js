import { appDb } from './database.js';

export class RowLevelSecurity {
  /**
   * Verify that an authenticated user has permission to read a record in a table.
   * Admins can read all records.
   * Standard users can only read records where user_id = authUser.id.
   */
  static assertOwnership(table, recordId, authUser) {
    if (!authUser || !authUser.id) {
      const err = new Error('Access Denied: Unauthenticated requests cannot access protected records');
      err.statusCode = 401;
      throw err;
    }

    if (authUser.role === 'admin') {
      return true; // Admins have system-wide oversight
    }

    const allowedTables = ['orders', 'user_sessions', 'user_quotas', 'users'];
    if (!allowedTables.includes(table)) {
      const err = new Error(`Security Violation: Table ${table} is not authorized for RLS query`);
      err.statusCode = 403;
      throw err;
    }

    const idCol = table === 'user_sessions' ? 'session_id' : 'id';
    const userCol = table === 'users' ? 'id' : 'user_id';

    const record = appDb.queryOne(
      `SELECT ${userCol} AS owner_id FROM ${table} WHERE ${idCol} = ?`,
      [recordId]
    );

    if (!record) {
      const err = new Error('Record not found');
      err.statusCode = 404;
      throw err;
    }

    if (record.owner_id !== authUser.id) {
      // In logistics, drivers are allowed to view assigned orders AND view/accept pending broadcast orders
      if (table === 'orders' && authUser.role === 'driver') {
        const order = appDb.queryOne(
          'SELECT driver_id, status FROM orders WHERE id = ?',
          [recordId]
        );
        if (
          order &&
          (order.driver_id === authUser.id ||
            (order.driver_id === null && (order.status === 'pending' || order.status === 'PENDING_BROADCAST')))
        ) {
          return true;
        }
      }

      const err = new Error('Access Forbidden: You do not have permission to access or modify this record');
      err.statusCode = 403;
      throw err;
    }

    return true;
  }

  /**
   * Safe RLS-scoped SELECT query for a user's records
   */
  static getUserRecords(table, authUser, additionalConditions = '', params = []) {
    if (!authUser || !authUser.id) {
      const err = new Error('Access Denied: Unauthenticated access');
      err.statusCode = 401;
      throw err;
    }

    const allowedTables = ['orders', 'user_sessions', 'user_quotas'];
    if (!allowedTables.includes(table)) {
      throw new Error(`Security Violation: Table ${table} is not an RLS-enabled table`);
    }

    let sql = `SELECT * FROM ${table} WHERE user_id = ?`;
    const queryParams = [authUser.id];

    if (additionalConditions) {
      sql += ` AND (${additionalConditions})`;
      queryParams.push(...params);
    }

    sql += ' ORDER BY created_at DESC';
    return appDb.query(sql, queryParams);
  }

  /**
   * Sanitizes request payloads to prevent mass-assignment and privilege escalation attacks.
   * Strips unexpected fields, prototype pollution attempts, and protected columns (role, id, password_hash).
   */
  static sanitizePayload(payload, allowedKeys = []) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return {};
    }

    const sanitized = {};
    for (const key of allowedKeys) {
      // Guard against prototype pollution
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(payload, key) && payload[key] !== undefined) {
        sanitized[key] = payload[key];
      }
    }
    return sanitized;
  }
}
