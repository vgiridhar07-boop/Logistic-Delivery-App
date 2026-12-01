import { useState, useEffect } from 'react';
import { Gauge, AlertTriangle, AlertOctagon, Zap, ArrowUpRight, RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { ApiClient } from '../../services/apiClient.js';
import CardTokenCheckoutPanel from '../payments/CardTokenCheckoutPanel.jsx';

const UPGRADE_TIER_PRICING = {
  standard: 49900,
  enterprise: 249900,
};

export default function QuotaUsageMeter() {
  const { user, quota, refreshQuota } = useAuth();
  const [upgrading, setUpgrading] = useState(false);
  const [loadingQuota, setLoadingQuota] = useState(false);
  const [message, setMessage] = useState('');
  const [checkoutTier, setCheckoutTier] = useState(null);

  useEffect(() => {
    if (!quota) {
      setLoadingQuota(true);
      Promise.resolve(refreshQuota()).finally(() => setLoadingQuota(false));
    }
  }, [quota, refreshQuota]);

  if (!quota) {
    return (
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 text-center text-xs text-slate-500 flex flex-col items-center gap-3">
        <Gauge className="w-6 h-6 text-blue-500" />
        <span>{loadingQuota ? 'Loading monthly API quota...' : 'Unable to load usage quota right now.'}</span>
        {!loadingQuota && (
          <button
            type="button"
            onClick={() => {
              setLoadingQuota(true);
              Promise.resolve(refreshQuota()).finally(() => setLoadingQuota(false));
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 text-blue-600 border border-blue-200 font-semibold hover:bg-blue-100 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        )}
      </div>
    );
  }

  const percent = quota.percentUsed;
  const isNearLimit = quota.isNearLimit;
  const isExceeded = quota.isExceeded;

  const getBarColor = () => {
    if (isExceeded) return 'bg-red-500';
    if (isNearLimit) return 'bg-amber-500';
    return 'bg-emerald-500';
  };

  const handleUpgrade = async (tier) => {
    setMessage('');
    if (user?.role !== 'admin') {
      setCheckoutTier(tier);
      return;
    }

    setUpgrading(true);
    try {
      const res = await ApiClient.post('/api/quota/upgrade', { tier });
      if (res.success) {
        setMessage(`Plan upgraded to ${tier.toUpperCase()} successfully!`);
        refreshQuota();
      }
    } catch (err) {
      setMessage(`Upgrade failed: ${err.message}`);
    } finally {
      setUpgrading(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
            <Gauge className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-800">Monthly Usage Quota</h3>
            <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
              {quota.tier} Plan
            </span>
          </div>
        </div>

        <span className="text-xs font-bold text-slate-700">
          {quota.requestsConsumed.toLocaleString()} / {quota.requestsLimit.toLocaleString()} calls
        </span>
      </div>

      {/* Progress Bar */}
      <div className="w-full bg-slate-100 rounded-full h-3 overflow-hidden">
        <div
          className={`h-full transition-all duration-500 ${getBarColor()}`}
          style={{ width: `${percent}%` }}
        />
      </div>

      <div className="flex items-center justify-between text-[11px] text-slate-500 mt-2">
        <span>{percent}% consumed</span>
        <span>Resets: {new Date(quota.billingPeriodEnd).toLocaleDateString()}</span>
      </div>

      {/* Threshold Warning Alerts */}
      {isExceeded && (
        <div className="mt-3 bg-red-50 border border-red-200 rounded-xl p-3 flex items-start gap-2.5 text-xs text-red-800">
          <AlertOctagon className="w-4 h-4 text-red-600 mt-0.5 flex-shrink-0" />
          <div>
            <span className="font-bold block">100% Quota Exceeded!</span>
            <span>API operations are paused until your quota resets or you upgrade your subscription tier.</span>
          </div>
        </div>
      )}

      {isNearLimit && !isExceeded && (
        <div className="mt-3 bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2.5 text-xs text-amber-800">
          <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 flex-shrink-0" />
          <div>
            <span className="font-bold block">80% Quota Warning</span>
            <span>You have consumed over 80% of your plan allowance. Upgrade to prevent service disruption.</span>
          </div>
        </div>
      )}

      {message && (
        <div className="mt-2 text-xs text-blue-700 font-medium">
          {message}
        </div>
      )}

      {/* Quick Upgrade Buttons (min 48px touch target for mobile) */}
      <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs text-slate-500 flex items-center gap-1">
          <Zap className="w-3.5 h-3.5 text-amber-500" /> Need more capacity?
        </span>

        <div className="flex items-center gap-2">
          {quota.tier === 'free' && (
            <button
              type="button"
              disabled={upgrading}
              onClick={() => handleUpgrade('standard')}
              className="min-h-[48px] px-3 py-1.5 rounded-xl text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>{user?.role === 'admin' ? 'Upgrade to Standard (10k)' : 'Standard 10k (₹499)'}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
          {quota.tier !== 'enterprise' && (
            <button
              type="button"
              disabled={upgrading}
              onClick={() => handleUpgrade('enterprise')}
              className="min-h-[48px] px-3 py-1.5 rounded-xl text-xs font-bold text-purple-600 bg-purple-50 hover:bg-purple-100 border border-purple-200 transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span>{user?.role === 'admin' ? 'Enterprise (100k)' : 'Enterprise 100k (₹2,499)'}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {checkoutTier && (
        <CardTokenCheckoutPanel
          orderId={`quota_${checkoutTier}_${user?.id || 'usr'}`}
          amountMinor={UPGRADE_TIER_PRICING[checkoutTier] || 49900}
          currency="INR"
          customMetadata={{
            purpose: 'quota_upgrade',
            tier: checkoutTier,
            user_id: user?.id,
          }}
          onCancel={() => setCheckoutTier(null)}
          onPaymentSuccess={async (receipt) => {
            setUpgrading(true);
            try {
              const res = await ApiClient.post('/api/quota/upgrade', {
                tier: checkoutTier,
                paymentIntentId: receipt.id,
              });
              setCheckoutTier(null);
              if (res.success) {
                setMessage(`Plan upgraded to ${checkoutTier.toUpperCase()} after verified payment!`);
                refreshQuota();
              }
            } catch (err) {
              setMessage(`Upgrade failed: ${err.message}`);
            } finally {
              setUpgrading(false);
            }
          }}
        />
      )}
    </div>
  );
}
