import { useState, useEffect, useCallback } from 'react';
import {
  IndianRupee,
  RefreshCw,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Percent,
  Landmark,
  Package,
  ChevronLeft,
  ChevronRight,
  FlaskConical,
} from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';
import { formatLocationAddress } from '../../services/locationSearchService.js';

function SettlementBadge({ status }) {
  const styles = {
    SETTLED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    PROCESSING: 'bg-blue-50 text-blue-800 border-blue-200',
    PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
    FAILED: 'bg-red-50 text-red-800 border-red-200',
    REVERSED: 'bg-slate-100 text-slate-700 border-slate-300',
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border uppercase ${styles[status] || styles.PENDING}`}>
      {status || 'PENDING'}
    </span>
  );
}

export default function DriverEarningsDashboard() {
  const [summary, setSummary] = useState(null);
  const [history, setHistory] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadEarnings = useCallback(async (targetPage = 1) => {
    setLoading(true);
    setError('');
    try {
      const [sumRes, histRes] = await Promise.all([
        ApiClient.get('/api/driver/earnings/summary'),
        ApiClient.get(`/api/driver/earnings/history?page=${targetPage}&limit=10`),
      ]);
      if (sumRes?.success) setSummary(sumRes.data);
      if (histRes?.success) {
        setHistory(histRes.data || []);
        if (histRes.pagination) setPagination(histRes.pagination);
      }
    } catch (err) {
      setError(err.message || 'Unable to load driver earnings ledger');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEarnings(1);
  }, [loadEarnings]);

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* Header */}
      <div className="bg-white rounded-[20px] border border-[#E2E8F0] p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-[#0F172A]">Driver Earnings &amp; Settlements</h1>
            {summary?.paymentMode === 'DEMO' && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-[10px] font-bold text-[#0F172A]">
                <FlaskConical className="w-3 h-3 text-[#FF7A00]" />
                DEMO LEDGER ACTIVE
              </span>
            )}
          </div>
          <p className="text-xs text-[#475569] mt-0.5">
            Server-verified gross fares, SwiftLoad commission ({summary?.commissionPercentage ?? 10}%), and payout settlements.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadEarnings(pagination.page)}
          className="px-4 py-2 rounded-[12px] border border-[#E2E8F0] hover:border-[#0F172A] bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] flex items-center gap-2 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Ledger</span>
        </button>
      </div>

      {error && (
        <div className="rounded-[14px] border border-red-200 bg-red-50 p-3 text-xs text-red-800 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 tabular-nums">
        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#475569] font-semibold">
            <span>Completed Orders</span>
            <Package className="w-4 h-4 text-[#FF7A00]" />
          </div>
          <p className="text-2xl font-bold text-[#0F172A] mt-2">{summary?.totalCompletedOrders ?? 0}</p>
          <p className="text-[11px] text-[#475569] mt-0.5">{summary?.paidOrdersCount ?? 0} verified paid</p>
        </div>

        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#475569] font-semibold">
            <span>Gross Earnings</span>
            <IndianRupee className="w-4 h-4 text-[#0F172A]" />
          </div>
          <p className="text-2xl font-bold text-[#0F172A] mt-2">
            ₹{(summary?.totalGrossRupees ?? 0).toLocaleString()}
          </p>
          <p className="text-[11px] text-[#475569] mt-0.5">Total customer fare</p>
        </div>

        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#475569] font-semibold">
            <span>SwiftLoad Commission</span>
            <Percent className="w-4 h-4 text-red-500" />
          </div>
          <p className="text-2xl font-bold text-red-600 mt-2">
            - ₹{(summary?.totalCommissionRupees ?? 0).toLocaleString()}
          </p>
          <p className="text-[11px] text-[#475569] mt-0.5">{summary?.commissionPercentage ?? 10}% platform fee</p>
        </div>

        <div className="bg-[#FFF4E5] rounded-[16px] border-2 border-[#0F172A] p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs text-[#0F172A] font-bold">
            <span>Net Driver Earnings</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
          </div>
          <p className="text-2xl font-bold text-emerald-700 mt-2">
            ₹{(summary?.netDriverEarningsRupees ?? 0).toLocaleString()}
          </p>
          <p className="text-[11px] text-[#475569] mt-0.5">Payable driver share</p>
        </div>
      </div>

      {/* Settlement Status Breakdown & Easy Split Status */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3 tabular-nums">
        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700">
            <Clock className="w-3.5 h-3.5" />
            <span>Pending Settlement</span>
          </div>
          <p className="text-lg font-bold text-[#0F172A] mt-1">
            ₹{(summary?.pendingSettlementRupees ?? 0).toLocaleString()}
          </p>
        </div>

        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
            <Landmark className="w-3.5 h-3.5" />
            <span>Settled Payouts</span>
          </div>
          <p className="text-lg font-bold text-[#0F172A] mt-1">
            ₹{(summary?.settledRupees ?? 0).toLocaleString()}
          </p>
        </div>

        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-red-700">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Failed Settlements</span>
          </div>
          <p className="text-lg font-bold text-[#0F172A] mt-1">
            ₹{(summary?.failedSettlementRupees ?? 0).toLocaleString()}
          </p>
        </div>

        <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 text-xs space-y-1">
          <span className="font-bold text-[#0F172A] block">Easy Split Onboarding</span>
          <span className="block text-[#475569]">
            KYC: <strong className="text-[#0F172A]">{summary?.vendorOnboarding?.kycStatus || 'NOT_SUBMITTED'}</strong>
          </span>
          <span className="block text-[#475569]">
            Vendor ID: <span className="font-mono">{summary?.vendorOnboarding?.vendorId || 'Pending Approval'}</span>
          </span>
        </div>
      </div>

      {/* Transaction & Settlement History */}
      <div className="bg-white rounded-[20px] border border-[#E2E8F0] shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-[#0F172A]">Transaction &amp; Settlement History</h2>
            <p className="text-[11px] text-[#475569]">
              Immutable ledger entries ({pagination.total} total)
            </p>
          </div>
        </div>

        {history.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#475569]">
            No settled or initiated marketplace transactions recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {history.map((item) => (
              <div key={item.id} className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs tabular-nums">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-bold text-[#0F172A]">#{String(item.orderId).slice(0, 12)}</span>
                    {item.isDemo && (
                      <span className="px-2 py-0.5 rounded-full bg-[#FFF4E5] border border-[#0F172A] text-[10px] font-bold text-[#0F172A]">
                        DEMO
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-700">
                      Pay: {item.paymentStatus}
                    </span>
                    <SettlementBadge status={item.settlementStatus} />
                  </div>
                  <p className="text-[#475569] truncate">
                    {formatLocationAddress(item.pickupAddress, 'Pickup')} &rarr; {formatLocationAddress(item.dropAddress, 'Drop')}
                  </p>
                  <p className="text-[11px] text-slate-400 font-mono">
                    {new Date(item.createdAt).toLocaleString()} &bull; {item.gatewayOrderId}
                  </p>
                </div>

                <div className="flex items-center gap-5 flex-shrink-0">
                  <div className="text-right">
                    <span className="text-[10px] text-[#475569] block">Gross / Fee</span>
                    <span className="font-mono text-[#0F172A]">
                      ₹{item.grossAmountRupees} / <span className="text-red-600">-₹{item.commissionRupees}</span>
                    </span>
                  </div>
                  <div className="text-right min-w-[84px]">
                    <span className="text-[10px] text-[#475569] block">Net Share</span>
                    <span className="text-base font-bold text-emerald-700 font-mono">
                      ₹{item.driverShareRupees}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between text-xs">
            <span className="text-[#475569]">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1 || loading}
                onClick={() => loadEarnings(pagination.page - 1)}
                className="px-3 py-1.5 rounded-lg border border-[#E2E8F0] bg-white disabled:opacity-50 cursor-pointer flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => loadEarnings(pagination.page + 1)}
                className="px-3 py-1.5 rounded-lg border border-[#E2E8F0] bg-white disabled:opacity-50 cursor-pointer flex items-center gap-1"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
