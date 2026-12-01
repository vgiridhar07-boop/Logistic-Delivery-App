import { useState, useEffect, useCallback } from 'react';
import { Smartphone, Tablet, Monitor, ShieldAlert, LogOut, CheckCircle2, Clock, Globe } from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';
import { useAuth } from '../../context/AuthContext.jsx';

export default function ActiveDevicesList() {
  const { session, securityAlerts, revokeSession, revokeAllOtherSessions } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionMessage, setActionMessage] = useState('');
  const [error, setError] = useState('');

  const fetchSessions = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ApiClient.get('/api/sessions');
      if (res.success && Array.isArray(res.data)) {
        setSessions(res.data);
      }
    } catch (err) {
      setError(err.message || 'Failed to retrieve active sessions');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSessions();
  }, [fetchSessions]);

  const handleRevokeSingle = async (sessionId) => {
    setError('');
    try {
      await revokeSession(sessionId);
      setActionMessage('Device session has been successfully revoked.');
      fetchSessions();
    } catch (err) {
      setError(err.message || 'Could not revoke session.');
    }
  };

  const handleRevokeOthers = async () => {
    setError('');
    try {
      const res = await revokeAllOtherSessions();
      setActionMessage(`Signed out of ${res.revokedCount || 0} other device(s).`);
      fetchSessions();
    } catch (err) {
      setError(err.message || 'Could not revoke other sessions.');
    }
  };

  const getDeviceIcon = (type) => {
    switch (type) {
      case 'mobile':
        return <Smartphone className="w-5 h-5 text-emerald-600" />;
      case 'tablet':
        return <Tablet className="w-5 h-5 text-indigo-600" />;
      default:
        return <Monitor className="w-5 h-5 text-blue-600" />;
    }
  };

  const activeSessions = sessions.filter((s) => s.is_revoked === 0);
  const otherActiveSessions = activeSessions.filter((s) => !s.isCurrent);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <Monitor className="w-5 h-5 text-blue-500" />
            Active Devices & Sessions
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage all devices currently signed into your account.
          </p>
        </div>

        {otherActiveSessions.length > 0 && (
          <button
            type="button"
            onClick={handleRevokeOthers}
            className="min-h-[48px] px-4 py-2.5 rounded-xl font-semibold text-xs text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out All Other Devices ({otherActiveSessions.length})</span>
          </button>
        )}
      </div>

      {/* Security Alerts Banner */}
      {securityAlerts && securityAlerts.length > 0 && (
        <div className="mt-4 bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-3 text-xs text-amber-800">
          <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div>
            <span className="font-bold block">Security Notification</span>
            <span>{securityAlerts[0].details || 'Recent login detected from a new device type or location.'}</span>
          </div>
        </div>
      )}

      {/* Action / Error Notification */}
      {actionMessage && (
        <div className="mt-3 bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-800 font-medium">
          {actionMessage}
        </div>
      )}
      {error && (
        <div className="mt-3 bg-red-50 border border-red-200 rounded-xl p-3 text-xs text-red-700 font-medium">
          {error}
        </div>
      )}

      {/* Device List */}
      <div className="mt-4 space-y-3">
        {loading ? (
          <div className="py-8 text-center text-xs text-slate-400">Loading active devices...</div>
        ) : activeSessions.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-400">No active sessions found.</div>
        ) : (
          activeSessions.map((s) => (
            <div
              key={s.session_id}
              className={`rounded-xl border p-3.5 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                s.isCurrent
                  ? 'border-emerald-200 bg-emerald-50/40 shadow-sm'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center flex-shrink-0 mt-0.5">
                  {getDeviceIcon(s.device_type)}
                </div>

                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-slate-800 capitalize">
                      {s.device_type} • {s.os_name}
                    </span>
                    {s.isCurrent && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700 border border-emerald-200">
                        <CheckCircle2 className="w-3 h-3" /> Current Device
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-600 mt-0.5">{s.client_name}</p>

                  <div className="flex items-center gap-3 text-[11px] text-slate-400 mt-1 flex-wrap">
                    <span className="flex items-center gap-1">
                      <Globe className="w-3 h-3" /> {s.ip_address} ({s.location_summary || 'India'})
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Active: {new Date(s.last_active_time).toLocaleTimeString()}
                    </span>
                  </div>
                </div>
              </div>

              {!s.isCurrent && (
                <button
                  type="button"
                  onClick={() => handleRevokeSingle(s.session_id)}
                  className="min-h-[48px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:text-red-600 hover:bg-red-50 border border-slate-200 hover:border-red-200 transition-colors cursor-pointer self-end sm:self-center"
                >
                  Revoke Device
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
