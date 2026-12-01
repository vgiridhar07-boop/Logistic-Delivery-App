import { useState, useEffect, useCallback, useMemo } from 'react';
import { Package, Truck, MapPin, Clock, ArrowRight, RefreshCw, AlertCircle } from 'lucide-react';
import { ApiClient } from '../services/apiClient.js';
import { useApp } from '../context/AppContext.jsx';
import { formatLocationAddress } from '../services/locationSearchService.js';

export default function OrdersList({ onSelectOrder }) {
  const { state, dispatch } = useApp();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ApiClient.get('/api/orders');
      if (res.success && Array.isArray(res.data)) {
        setOrders(res.data);
      }
    } catch (err) {
      setError(err.message || 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  const getStatusBadge = (status) => {
    switch (status) {
      case 'delivered':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'in_transit':
      case 'picked_up':
        return 'bg-blue-50 text-blue-700 border-blue-200 animate-pulse';
      case 'assigned':
        return 'bg-indigo-50 text-indigo-700 border-indigo-200';
      default:
        return 'bg-amber-50 text-amber-700 border-amber-200';
    }
  };

  const filteredOrders = useMemo(() => {
    const q = String(state.globalSearchQuery || '').trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((order) => {
      const pickupText = formatLocationAddress(order.pickup_address).toLowerCase();
      const dropText = formatLocationAddress(order.drop_address).toLowerCase();
      return (
        String(order.id || '').toLowerCase().includes(q) ||
        String(order.status || '').toLowerCase().includes(q) ||
        String(order.vehicle_type || '').toLowerCase().includes(q) ||
        pickupText.includes(q) ||
        dropText.includes(q)
      );
    });
  }, [orders, state.globalSearchQuery]);

  const handleTrackLive = (order) => {
    dispatch({ type: 'SET_ACTIVE_ORDER', payload: order });
    dispatch({
      type: 'SET_PICKUP',
      payload: {
        address: formatLocationAddress(order.pickup_address),
        lat: order.pickup_lat,
        lng: order.pickup_lng,
      },
    });
    dispatch({
      type: 'SET_DROP',
      payload: {
        address: formatLocationAddress(order.drop_address),
        lat: order.drop_lat,
        lng: order.drop_lng,
      },
    });
    dispatch({ type: 'SET_PRICE', payload: order.total_price });
    dispatch({ type: 'SET_DISTANCE', payload: order.distance_km || 0 });
    dispatch({ type: 'SET_PAGE', payload: 'liveTracking' });
    if (onSelectOrder) onSelectOrder(order);
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-6">
      <div className="flex items-center justify-between pb-4 border-b border-slate-100">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <Package className="w-5 h-5 text-blue-600" />
            Your Deliveries & Orders
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Real-time status of your active and past consignments.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchOrders}
          className="p-2 rounded-xl text-slate-500 hover:text-slate-800 hover:bg-slate-100 transition-colors cursor-pointer"
          title="Refresh orders"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-blue-500' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="mt-4 bg-red-50 border border-red-200 rounded-xl p-3 flex items-center gap-2 text-xs text-red-700">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="mt-4 space-y-3">
        {loading && orders.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">Loading orders...</div>
        ) : filteredOrders.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
            <Truck className="w-8 h-8 text-slate-300" />
            <span>
              {state.globalSearchQuery
                ? `No orders matching "${state.globalSearchQuery}".`
                : 'No orders booked yet. Start your first consignment booking!'}
            </span>
          </div>
        ) : (
          filteredOrders.map((order) => (
            <div
              key={order.id}
              className="rounded-xl border border-slate-200 p-4 hover:border-blue-300 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-2 flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-xs font-bold text-slate-800">
                    #{String(order.id || '').slice(0, 12)}
                  </span>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold border uppercase tracking-wider ${getStatusBadge(
                      order.status
                    )}`}
                  >
                    {(order.status || 'pending').replace('_', ' ')}
                  </span>
                  <span className="text-xs text-slate-400">
                    ₹{order.total_price} • {order.vehicle_type}
                  </span>
                </div>

                {/* Pickup and Drop summaries */}
                <div className="space-y-1 text-xs text-slate-600">
                  <div className="flex items-center gap-2 truncate">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
                    <span className="truncate">{formatLocationAddress(order.pickup_address, 'Origin')}</span>
                  </div>
                  <div className="flex items-center gap-2 truncate">
                    <span className="w-2 h-2 rounded-full bg-red-500 flex-shrink-0" />
                    <span className="truncate">{formatLocationAddress(order.drop_address, 'Destination')}</span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-400 flex items-center gap-2">
                  <Clock className="w-3 h-3" />
                  <span>Placed: {new Date(order.created_at).toLocaleString()}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleTrackLive(order)}
                className="min-h-[48px] px-4 py-2 rounded-xl text-xs font-bold text-blue-600 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors flex items-center justify-center gap-1.5 cursor-pointer flex-shrink-0"
              >
                <span>Track Live</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
