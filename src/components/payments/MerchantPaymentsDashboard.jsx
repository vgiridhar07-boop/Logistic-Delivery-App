import { useState, useEffect, useCallback } from 'react';
import {
  Landmark,
  RefreshCw,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  FileSpreadsheet,
  Webhook,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { ApiClient } from '../../services/apiClient.js';
import {
  formatMinorCurrency,
  generateClientIdempotencyKey,
} from '../../services/hostedVaultClient.js';

export default function MerchantPaymentsDashboard() {
  const [subTab, setSubTab] = useState('intents'); // 'intents' | 'ledger' | 'outbox' | 'reconciliation'
  const [intents, setIntents] = useState([]);
  const [selectedIntent, setSelectedIntent] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [ledgerTxs, setLedgerTxs] = useState([]);
  const [outboxEvents, setOutboxEvents] = useState([]);
  const [reconRuns, setReconRuns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', message: '' });

  // Refund confirmation prompt state
  const [refundTarget, setRefundTarget] = useState(null);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundReason, setRefundReason] = useState('');

  // Reconciliation CSV manual run
  const [reconCsv, setReconCsv] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [intRes, accRes, txRes, outRes, recRes] = await Promise.all([
        ApiClient.get('/api/v1/payment-intents'),
        ApiClient.get('/api/v1/ledger/accounts'),
        ApiClient.get('/api/v1/ledger/transactions'),
        ApiClient.get('/api/v1/outbox/events'),
        ApiClient.get('/api/v1/reconciliation/runs'),
      ]);
      if (intRes.success) setIntents(intRes.data || []);
      if (accRes.success) setAccounts(accRes.data || []);
      if (txRes.success) setLedgerTxs(txRes.data || []);
      if (outRes.success) setOutboxEvents(outRes.data || []);
      if (recRes.success) setReconRuns(recRes.data || []);
    } catch (err) {
      setFeedback({ type: 'error', message: err.message || 'Failed to load payment ops data' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleInspectIntent = async (intentId) => {
    if (selectedIntent?.id === intentId) {
      setSelectedIntent(null);
      return;
    }
    try {
      const res = await ApiClient.get(`/api/v1/payment-intents/${intentId}`);
      if (res.success) setSelectedIntent(res.data);
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleTriggerRefund = async (e) => {
    e.preventDefault();
    if (!refundTarget) return;
    setFeedback({ type: '', message: '' });
    try {
      const res = await ApiClient.post(
        '/api/v1/refunds',
        {
          paymentIntentId: refundTarget.id,
          amountMinor: refundAmountInput.trim(),
          reason: refundReason.trim() || 'Merchant initiated refund',
        },
        {
          headers: {
            'Idempotency-Key': generateClientIdempotencyKey(`refund_${refundTarget.id}`),
          },
        }
      );
      setFeedback({
        type: 'success',
        message: `Refund ${res.data.refund.id} succeeded (${formatMinorCurrency(
          res.data.refund.amountMinor,
          res.data.refund.currency
        )})`,
      });
      setRefundTarget(null);
      setRefundAmountInput('');
      setRefundReason('');
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleDispatchOutbox = async () => {
    try {
      const res = await ApiClient.post('/api/v1/outbox/dispatch', {});
      setFeedback({
        type: 'success',
        message: `Dispatched batch: claimed ${res.data.claimed}, delivered ${res.data.delivered}, retried ${res.data.retried}, dead-lettered ${res.data.deadLettered}`,
      });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleReplayOutbox = async (eventId) => {
    try {
      await ApiClient.post(`/api/v1/outbox/events/${eventId}/replay`, {});
      setFeedback({ type: 'success', message: `Event ${eventId} re-queued for delivery` });
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  const handleRunReconciliation = async (e) => {
    e.preventDefault();
    try {
      const res = await ApiClient.post('/api/v1/reconciliation/run', {
        runDate: new Date().toISOString().slice(0, 10),
        acquirerName: 'sandbox_primary',
        settlementRecords: reconCsv,
      });
      setFeedback({
        type: res.data.discrepancyCount === 0 ? 'success' : 'error',
        message: `Reconciliation completed: ${res.data.matchedCount} matched, ${res.data.discrepancyCount} discrepancies`,
      });
      setReconCsv('');
      await loadAll();
    } catch (err) {
      setFeedback({ type: 'error', message: err.message });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Landmark className="w-6 h-6 text-slate-800" />
            Merchant Payments & Double-Entry Ledger Operations
          </h2>
          <p className="text-xs text-slate-500">
            Integer minor-unit ledger balances, immutable payment timelines, refunds, outbox delivery, and 3-way settlement reconciliation.
          </p>
        </div>

        <button
          type="button"
          onClick={loadAll}
          className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 flex items-center gap-2 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Data</span>
        </button>
      </div>

      {feedback.message && (
        <div
          className={`rounded-xl p-3 border text-xs flex items-center gap-2 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-700'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'intents', label: `Payment Intents (${intents.length})` },
          { id: 'ledger', label: `Ledger Accounts (${accounts.length})` },
          { id: 'outbox', label: `Outbox Webhooks (${outboxEvents.length})` },
          { id: 'reconciliation', label: `3-Way Reconciliation (${reconRuns.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
              subTab === tab.id
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: PAYMENT INTENTS */}
      {subTab === 'intents' && (
        <div className="space-y-3">
          {intents.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-500">
              No v1 payment intents recorded yet.
            </div>
          ) : (
            intents.map((pi) => {
              const isExpanded = selectedIntent?.id === pi.id;
              const refundableMinor = BigInt(pi.capturedMinor || '0') - BigInt(pi.refundedMinor || '0');
              return (
                <div key={pi.id} className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                  <div className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleInspectIntent(pi.id)}
                          className="font-mono text-xs font-bold text-slate-900 flex items-center gap-1 hover:underline cursor-pointer"
                        >
                          {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                          {pi.id}
                        </button>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-800 border border-slate-300">
                          {pi.status}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 font-mono">
                        Amount: {formatMinorCurrency(pi.amountMinor, pi.currency)} | Captured:{' '}
                        {formatMinorCurrency(pi.capturedMinor, pi.currency)} | Refunded:{' '}
                        {formatMinorCurrency(pi.refundedMinor, pi.currency)}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {refundableMinor > 0n && (
                        <button
                          type="button"
                          onClick={() => {
                            setRefundTarget(pi);
                            setRefundAmountInput(refundableMinor.toString());
                          }}
                          className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold cursor-pointer"
                        >
                          Refund
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleInspectIntent(pi.id)}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
                      >
                        Timeline
                      </button>
                    </div>
                  </div>

                  {isExpanded && selectedIntent && (
                    <div className="border-t border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
                      <div>
                        <h4 className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-1.5">
                          Immutable State Timeline
                        </h4>
                        <div className="space-y-1">
                          {(selectedIntent.stateTimeline || []).map((ev) => (
                            <div key={ev.id} className="font-mono text-[11px] text-slate-700 flex flex-wrap gap-2">
                              <span className="text-slate-400">{ev.created_at}</span>
                              <span>
                                {ev.from_status || 'START'} -&gt; <strong>{ev.to_status}</strong>
                              </span>
                              <span className="text-slate-500">({ev.reason})</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <h4 className="font-bold text-slate-700 uppercase tracking-wider text-[10px] mb-1.5">
                          Acquirer Charge Attempts ({(selectedIntent.chargeAttempts || []).length})
                        </h4>
                        <div className="space-y-1">
                          {(selectedIntent.chargeAttempts || []).map((att) => (
                            <div key={att.id} className="font-mono text-[11px] text-slate-700">
                              #{att.attempt_number} [{att.acquirer_name}] status={att.status} risk={att.risk_score ?? 'n/a'}{' '}
                              {att.decline_code ? `decline=${att.decline_code}` : ''}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}

          {/* Refund Confirmation Modal */}
          {refundTarget && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
              <form
                onSubmit={handleTriggerRefund}
                className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-full p-5 space-y-4"
              >
                <h3 className="text-sm font-bold text-slate-900">Confirm Full / Partial Refund</h3>
                <p className="text-xs text-slate-500 font-mono break-all">Intent: {refundTarget.id}</p>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">
                    Refund Amount (Minor Units / Paise)
                  </label>
                  <input
                    type="text"
                    required
                    value={refundAmountInput}
                    onChange={(e) => setRefundAmountInput(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">
                    Reason
                  </label>
                  <input
                    type="text"
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="Customer requested cancellation"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                  >
                    Execute Refund
                  </button>
                  <button
                    type="button"
                    onClick={() => setRefundTarget(null)}
                    className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DOUBLE-ENTRY LEDGER */}
      {subTab === 'ledger' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {accounts.map((acc) => (
              <div key={acc.accountCode} className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
                <div className="text-[10px] font-mono font-bold uppercase text-slate-500">
                  {acc.accountType} • {acc.currency}
                </div>
                <div className="text-xs font-mono font-bold text-slate-900 mt-0.5 truncate" title={acc.accountCode}>
                  {acc.accountCode}
                </div>
                <div className="text-xl font-black font-mono text-slate-900 mt-2">
                  {formatMinorCurrency(acc.normalBalanceMinor, acc.currency)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-1">
                  DR: {acc.debitsMinor} | CR: {acc.creditsMinor}
                </div>
              </div>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Immutable Journal Entries ({ledgerTxs.length})
            </h3>
            {ledgerTxs.map((tx) => (
              <div key={tx.id} className="border-t border-slate-100 pt-2 text-xs font-mono space-y-1">
                <div className="font-bold text-slate-800">
                  [{tx.reference_type.toUpperCase()}] {tx.description}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 text-[11px] text-slate-600 pl-2">
                  {tx.entries.map((e) => (
                    <div key={e.id}>
                      {e.direction} {e.account_code}: {e.amount_minor} {e.currency}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: TRANSACTIONAL OUTBOX */}
      {subTab === 'outbox' && (
        <div className="space-y-3">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleDispatchOutbox}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Webhook className="w-3.5 h-3.5" />
              <span>Dispatch Pending Webhooks</span>
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100">
            {outboxEvents.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No outbox events logged.</div>
            ) : (
              outboxEvents.map((ev) => (
                <div key={ev.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-slate-900">{ev.eventType}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-700 border border-slate-200">
                        {ev.status}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        attempts={ev.attemptCount}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      id={ev.id} aggregate={ev.aggregateId}
                    </div>
                    {ev.lastError && <div className="text-red-600 font-mono text-[11px]">{ev.lastError}</div>}
                  </div>

                  {ev.status !== 'delivered' && (
                    <button
                      type="button"
                      onClick={() => handleReplayOutbox(ev.id)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1 cursor-pointer self-start"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Replay</span>
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 4: 3-WAY RECONCILIATION */}
      {subTab === 'reconciliation' && (
        <div className="space-y-4">
          <form onSubmit={handleRunReconciliation} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4" />
              <span>Run Acquirer CSV 3-Way Reconciliation</span>
            </h3>
            <textarea
              rows={3}
              required
              value={reconCsv}
              onChange={(e) => setReconCsv(e.target.value)}
              placeholder="acquirer_tx_id,payment_intent_id,gross_minor,fee_minor,currency,status"
              className="w-full p-3 rounded-xl border border-slate-300 font-mono text-xs"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              Execute 3-Way Match
            </button>
          </form>

          <div className="space-y-3">
            {reconRuns.map((run) => (
              <div key={run.id} className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between font-mono">
                  <span className="font-bold text-slate-900">
                    {run.run_date} • {run.acquirer_name}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 border border-slate-300">
                    {run.status} ({run.matched_count} matched / {run.discrepancy_count} discrepancies)
                  </span>
                </div>

                {run.discrepancies?.length > 0 && (
                  <div className="border-t border-slate-100 pt-2 space-y-1 font-mono text-[11px] text-red-700">
                    {run.discrepancies.map((d) => (
                      <div key={d.id}>
                        [{d.discrepancy_type}] intent={d.payment_intent_id || 'none'} tx={d.acquirer_tx_id || 'none'} expected={d.expected_minor} actual={d.actual_minor} {d.currency}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
