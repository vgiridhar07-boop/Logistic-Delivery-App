import { useState, useEffect, useCallback } from 'react';
import {
  BarChart3,
  Users,
  Smartphone,
  Monitor,
  Activity,
  ShieldCheck,
  ShieldAlert,
  Clock,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';

export default function AdminAnalyticsDashboard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchSummary = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ApiClient.get('/api/analytics/summary');
      if (res.success) {
        setData(res.data);
      }
    } catch (err) {
      setError(err.message || 'Access Denied: Admin role required for analytics dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  if (loading && !data) {
    return (
      <div className="py-16 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
        <RefreshCw className="w-5 h-5 animate-spin text-blue-500" />
        <span>Loading Administrator Analytics...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center text-xs text-red-700">
        <AlertTriangle className="w-6 h-6 text-red-600 mx-auto mb-2" />
        <span className="font-bold text-sm block mb-1">Administrative Access Required</span>
        <span>{error}</span>
      </div>
    );
  }

  const {
    dailyActiveUsers = 0,
    totalActiveSessions = 0,
    deviceRatios = { mobile: 0, desktop: 0, mobilePercent: 0, desktopPercent: 0 },
    osDistribution = [],
    securityMetrics = {},
    latencies = { p50Ms: 0, p95Ms: 0, p99Ms: 0, sampleSize: 0 },
    topConsumers = [],
    recentAlerts = [],
  } = data || {};

  return (
    <div className="space-y-6">
      {/* Dashboard Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-200">
        <div>
          <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-blue-600" />
            Security & System Telemetry Dashboard
          </h2>
          <p className="text-xs text-slate-500">
            Real-time privacy-compliant performance, device distribution, and security events.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchSummary}
          className="min-h-[48px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 flex items-center gap-2 transition-colors cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-500' : ''}`} />
          <span>Refresh Metrics</span>
        </button>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: DAU */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">Daily Active Users</span>
            <Users className="w-4 h-4 text-blue-500" />
          </div>
          <div className="text-2xl font-black text-slate-800">{dailyActiveUsers}</div>
          <span className="text-[11px] text-slate-400">Past 24 hours active accounts</span>
        </div>

        {/* Card 2: Mobile vs Desktop */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">Mobile vs Desktop</span>
            <Smartphone className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-black text-slate-800">
            {deviceRatios.mobilePercent}% <span className="text-xs font-normal text-slate-400">mobile</span>
          </div>
          <span className="text-[11px] text-slate-400">
            {deviceRatios.mobile} mobile / {deviceRatios.desktop} desktop ({totalActiveSessions} total)
          </span>
        </div>

        {/* Card 3: Security & Bot Defense */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">Security Interceptions</span>
            <ShieldAlert className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-black text-amber-600">
            {securityMetrics.rateLimitTriggers + securityMetrics.botBlocks}
          </div>
          <span className="text-[11px] text-slate-400">
            {securityMetrics.botBlocks} honeypot bots, {securityMetrics.rateLimitTriggers} 429 lockouts
          </span>
        </div>

        {/* Card 4: p95 Latency */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <div className="flex items-center justify-between text-slate-500 mb-2">
            <span className="text-xs font-semibold">p95 API Latency</span>
            <Clock className="w-4 h-4 text-purple-500" />
          </div>
          <div className="text-2xl font-black text-slate-800">{latencies.p95Ms} ms</div>
          <span className="text-[11px] text-slate-400">
            p50: {latencies.p50Ms}ms | p99: {latencies.p99Ms}ms
          </span>
        </div>
      </div>

      {/* Two Column Layout: OS & Latency Breakdown + Top Consumers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Operating Systems Distribution */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-500" />
            Operating System & Platform Breakdown
          </h3>
          <div className="space-y-2.5">
            {osDistribution.length === 0 ? (
              <span className="text-xs text-slate-400">No session telemetry recorded yet.</span>
            ) : (
              osDistribution.map((item) => (
                <div key={item.os_name} className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">{item.os_name}</span>
                  <div className="flex items-center gap-3">
                    <span className="text-slate-400">{item.count} sessions</span>
                    <div className="w-24 bg-slate-100 rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-blue-500 h-full rounded-full"
                        style={{
                          width: `${Math.min(100, (item.count / Math.max(1, totalActiveSessions)) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Top Quota Consumers */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            Top API Quota Consumers
          </h3>
          <div className="space-y-3">
            {topConsumers.length === 0 ? (
              <span className="text-xs text-slate-400">No quota consumption records.</span>
            ) : (
              topConsumers.map((c) => (
                <div key={c.email} className="flex items-center justify-between text-xs p-2 rounded-xl bg-slate-50 border border-slate-100">
                  <div>
                    <span className="font-bold text-slate-800 block">{c.name}</span>
                    <span className="text-[11px] text-slate-400">{c.email} ({c.tier})</span>
                  </div>
                  <div className="text-right">
                    <span className="font-bold text-slate-700">{c.api_requests_count} calls</span>
                    <span className="text-[10px] text-slate-400 block">{c.percent_used}% quota</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Security Audit Log Stream */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-sm">
        <h3 className="text-sm font-bold text-slate-800 mb-3 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-red-500" />
          Real-Time Security Audit Log
        </h3>
        <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
          {recentAlerts.length === 0 ? (
            <div className="py-4 text-xs text-slate-400">No security events triggered.</div>
          ) : (
            recentAlerts.map((log, index) => (
              <div key={index} className="py-2.5 flex items-start justify-between gap-4 text-xs">
                <div>
                  <span className="font-bold text-slate-800 block">{log.action}</span>
                  <span className="text-slate-500 text-[11px]">{log.details}</span>
                </div>
                <div className="text-right flex-shrink-0 text-[11px] text-slate-400 font-mono">
                  <span>{log.ip_address}</span>
                  <span className="block">{new Date(log.created_at).toLocaleTimeString()}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
