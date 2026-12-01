import { Component, useState, useEffect, useRef } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ApiClient } from './services/apiClient';
import { formatLocationAddress } from './services/locationSearchService';

// Layout & Security Modules
import AppLayout from './components/layout/AppLayout';
import ActiveDevicesList from './components/security/ActiveDevicesList';
import QuotaUsageMeter from './components/security/QuotaUsageMeter';
import PasswordResetModal from './components/security/PasswordResetModal';
import AdminAnalyticsDashboard from './components/analytics/AdminAnalyticsDashboard';
import MerchantPaymentsDashboard from './components/payments/MerchantPaymentsDashboard';
import DriverEarningsDashboard from './components/driver/DriverEarningsDashboard';
import ProtectedRoute from './components/auth/ProtectedRoute';
import OrdersList from './components/OrdersList';

// Core Logistics Workflows
import Payment from './pages/Payment';
import DriverAssigned from './pages/DriverAssigned';
import LiveTracking from './pages/LiveTracking';

// Driver Workflows
import DriverHome from './pages/DriverHome';
import DriverOrderDetail from './pages/DriverOrderDetail';

// Auth Page
import AuthPage from './pages/AuthPage';
import CustomerPortal from './pages/CustomerPortal';

function parseRouteLocation(pathname, userRole) {
  const cleanPath = String(pathname || '/').replace(/\/+$/, '') || '/';
  const normalizedRole = String(userRole || 'customer').trim().toLowerCase();
  const defaultTab = normalizedRole === 'admin' ? 'analytics' : 'transport';
  const defaultPage =
    normalizedRole === 'driver' ? 'driverHome' : normalizedRole === 'admin' ? 'analytics' : 'customerPortal';

  if (cleanPath === '/driver' || cleanPath === '/driver/login') {
    return { activeTab: defaultTab, currentPage: defaultPage, orderId: null };
  }
  if (cleanPath === '/driver/earnings') {
    return { activeTab: 'earnings', currentPage: defaultPage, orderId: null };
  }
  if (cleanPath === '/orders') return { activeTab: 'orders', currentPage: defaultPage, orderId: null };
  if (cleanPath === '/devices') return { activeTab: 'devices', currentPage: defaultPage, orderId: null };
  if (cleanPath === '/quota') return { activeTab: 'quota', currentPage: defaultPage, orderId: null };
  if (cleanPath === '/analytics') return { activeTab: 'analytics', currentPage: defaultPage, orderId: null };
  if (cleanPath === '/payments') return { activeTab: 'payments_ops', currentPage: defaultPage, orderId: null };

  const trackMatch = cleanPath.match(/^\/track\/([^/]+)$/);
  if (trackMatch) {
    return { activeTab: 'transport', currentPage: 'liveTracking', orderId: decodeURIComponent(trackMatch[1]) };
  }
  if (cleanPath === '/track') {
    return { activeTab: 'transport', currentPage: 'liveTracking', orderId: null };
  }

  const payMatch = cleanPath.match(/^\/pay\/([^/]+)$/);
  if (payMatch) {
    return { activeTab: 'transport', currentPage: 'payment', orderId: decodeURIComponent(payMatch[1]) };
  }
  if (cleanPath === '/pay') {
    return { activeTab: 'transport', currentPage: 'payment', orderId: null };
  }

  const drvOrderMatch = cleanPath.match(/^\/driver\/order\/([^/]+)$/);
  if (drvOrderMatch) {
    return {
      activeTab: 'transport',
      currentPage: 'driverOrderDetail',
      orderId: decodeURIComponent(drvOrderMatch[1]),
    };
  }
  if (cleanPath === '/driver/order') {
    return { activeTab: 'transport', currentPage: 'driverOrderDetail', orderId: null };
  }

  return { activeTab: defaultTab, currentPage: defaultPage, orderId: null };
}

function buildRoutePath({ role, activeTab, currentPage, orderId }) {
  if (activeTab === 'orders') return '/orders';
  if (activeTab === 'earnings') return '/driver/earnings';
  if (activeTab === 'devices') return '/devices';
  if (activeTab === 'quota') return '/quota';
  if (activeTab === 'analytics') return '/analytics';
  if (activeTab === 'payments_ops') return '/payments';

  if (currentPage === 'liveTracking') {
    return orderId ? `/track/${encodeURIComponent(orderId)}` : '/track';
  }
  if (currentPage === 'payment') {
    return orderId ? `/pay/${encodeURIComponent(orderId)}` : '/pay';
  }
  if (currentPage === 'driverOrderDetail' && role === 'driver') {
    return orderId ? `/driver/order/${encodeURIComponent(orderId)}` : '/driver/order';
  }
  return '/';
}

class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-[320px] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-2xl border border-red-200 shadow-lg p-6 text-center space-y-3">
            <h2 className="text-base font-bold text-slate-900">Unable to load view</h2>
            <p className="text-xs text-slate-600">{this.state.error.message || 'Unexpected rendering error'}</p>
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                if (this.props.onRecover) this.props.onRecover();
              }}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
            >
              Return to Home
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function MainContent({ activeTab, onSelectTab, onOpenPasswordReset }) {
  const { state, dispatch } = useApp();
  const { user } = useAuth();

  // Tab routing
  if (activeTab === 'devices') {
    return <ActiveDevicesList />;
  }

  if (activeTab === 'quota') {
    return <QuotaUsageMeter />;
  }

  if (activeTab === 'orders') {
    return (
      <OrdersList
        onSelectOrder={() => {
          if (user?.role === 'driver') {
            dispatch({ type: 'SET_PAGE', payload: 'driverOrderDetail' });
          }
          onSelectTab('transport');
        }}
      />
    );
  }

  if (activeTab === 'analytics') {
    return (
      <ProtectedRoute allowedRoles={['admin']} onOpenPasswordReset={onOpenPasswordReset}>
        <AdminAnalyticsDashboard />
      </ProtectedRoute>
    );
  }

  if (activeTab === 'payments_ops') {
    return (
      <ProtectedRoute allowedRoles={['admin']} onOpenPasswordReset={onOpenPasswordReset}>
        <MerchantPaymentsDashboard />
      </ProtectedRoute>
    );
  }

  if (activeTab === 'earnings') {
    return (
      <ProtectedRoute allowedRoles={['driver', 'admin']} onOpenPasswordReset={onOpenPasswordReset}>
        <DriverEarningsDashboard />
      </ProtectedRoute>
    );
  }

  // Phase 2: Strict Portal & Role Isolation
  // 1. Customer Role Isolation
  if (user?.role === 'customer') {
    if (state.currentPage === 'liveTracking') {
      return (
        <ProtectedRoute allowedRoles={['customer']} onOpenPasswordReset={onOpenPasswordReset}>
          <LiveTracking />
        </ProtectedRoute>
      );
    }
    if (state.currentPage === 'driverAssigned') {
      return (
        <ProtectedRoute allowedRoles={['customer']} onOpenPasswordReset={onOpenPasswordReset}>
          <DriverAssigned />
        </ProtectedRoute>
      );
    }
    if (state.currentPage === 'payment') {
      return (
        <ProtectedRoute allowedRoles={['customer']} onOpenPasswordReset={onOpenPasswordReset}>
          <Payment />
        </ProtectedRoute>
      );
    }
    return (
      <ProtectedRoute allowedRoles={['customer']} onOpenPasswordReset={onOpenPasswordReset}>
        <CustomerPortal />
      </ProtectedRoute>
    );
  }

  // 2. Driver Role Isolation
  if (user?.role === 'driver') {
    if (state.currentPage === 'driverOrderDetail') {
      return (
        <ProtectedRoute allowedRoles={['driver']} onOpenPasswordReset={onOpenPasswordReset}>
          <DriverOrderDetail />
        </ProtectedRoute>
      );
    }
    if (state.currentPage === 'liveTracking') {
      return (
        <ProtectedRoute allowedRoles={['driver']} onOpenPasswordReset={onOpenPasswordReset}>
          <LiveTracking />
        </ProtectedRoute>
      );
    }
    return (
      <ProtectedRoute allowedRoles={['driver']} onOpenPasswordReset={onOpenPasswordReset}>
        <DriverHome onOpenEarnings={() => onSelectTab('earnings')} />
      </ProtectedRoute>
    );
  }

  // 3. Admin Role Isolation
  if (user?.role === 'admin') {
    if (state.currentPage === 'liveTracking') {
      return (
        <ProtectedRoute allowedRoles={['admin']} onOpenPasswordReset={onOpenPasswordReset}>
          <LiveTracking />
        </ProtectedRoute>
      );
    }
    return (
      <ProtectedRoute allowedRoles={['admin']} onOpenPasswordReset={onOpenPasswordReset}>
        <AdminAnalyticsDashboard />
      </ProtectedRoute>
    );
  }

  return <CustomerPortal />;
}

function AuthenticatedApp() {
  const { user, loading } = useAuth();
  const { state, dispatch } = useApp();
  const [activeTab, setActiveTab] = useState('transport');
  const [isResetOpen, setIsResetOpen] = useState(false);

  const prevUserIdRef = useRef(null);
  const hydratedRouteRef = useRef(false);
  const isPopStateRef = useRef(false);

  // Hydrate deep URL routes on page refresh without losing trip/screen state
  const hydrateOrderFromRoute = async (orderId) => {
    if (!orderId) return;
    try {
      const res = await ApiClient.get(`/api/orders/${orderId}`);
      if (res?.success && res.data) {
        const order = res.data;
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
        dispatch({ type: 'SET_PRICE', payload: order.total_price || 0 });
        dispatch({ type: 'SET_DISTANCE', payload: order.distance_km || 0 });
        if (order.driverDetails) {
          dispatch({ type: 'SET_DRIVER', payload: order.driverDetails });
        }
        if (order.jobStatus || order.status) {
          dispatch({ type: 'SET_ORDER_STATUS', payload: order.jobStatus || order.status });
        }
      }
    } catch {
      // Fallback cleanly to portal if order no longer accessible
    }
  };

  // Reset tab & page state cleanly on login/logout or role changes
  useEffect(() => {
    dispatch({ type: 'RESET' });
    setActiveTab(user?.role === 'admin' ? 'analytics' : 'transport');
  }, [user?.id, user?.role, dispatch]);

  // Restore deep URL route after session initialization & clear URL on explicit logout
  useEffect(() => {
    if (loading) return;

    if (!user?.id) {
      if (prevUserIdRef.current) {
        window.history.replaceState({}, document.title, '/');
      }
      prevUserIdRef.current = null;
      hydratedRouteRef.current = false;
      return;
    }

    prevUserIdRef.current = user.id;
    const parsed = parseRouteLocation(window.location.pathname, user.role);
    setActiveTab(parsed.activeTab);
    dispatch({ type: 'SET_PAGE', payload: parsed.currentPage });
    if (parsed.orderId) {
      hydrateOrderFromRoute(parsed.orderId);
    }
    hydratedRouteRef.current = true;
  }, [user?.id, user?.role, loading, dispatch]);

  // Keep browser URL synced with current screen and active order ID
  useEffect(() => {
    if (!user?.id || !hydratedRouteRef.current) return;
    if (isPopStateRef.current) {
      isPopStateRef.current = false;
      return;
    }
    const targetPath = buildRoutePath({
      role: user.role,
      activeTab,
      currentPage: state.currentPage,
      orderId: state.activeOrder?.id || null,
    });
    if (window.location.pathname !== targetPath) {
      window.history.pushState(
        { activeTab, currentPage: state.currentPage, orderId: state.activeOrder?.id || null },
        '',
        targetPath
      );
    }
  }, [user?.id, user?.role, activeTab, state.currentPage, state.activeOrder?.id]);

  // Handle Browser Back / Forward navigation seamlessly
  useEffect(() => {
    const onPopState = () => {
      if (!user?.id) return;
      isPopStateRef.current = true;
      const parsed = parseRouteLocation(window.location.pathname, user.role);
      setActiveTab(parsed.activeTab);
      dispatch({ type: 'SET_PAGE', payload: parsed.currentPage });
      if (parsed.orderId && parsed.orderId !== state.activeOrder?.id) {
        hydrateOrderFromRoute(parsed.orderId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user?.id, user?.role, state.activeOrder?.id, dispatch]);

  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-slate-900 text-white">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-blue-400 border-t-transparent rounded-full animate-spin" />
          <span className="text-xs font-semibold text-slate-400">Verifying security session...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthPage onOpenPasswordReset={() => setIsResetOpen(true)} />
        <PasswordResetModal isOpen={isResetOpen} onClose={() => setIsResetOpen(false)} />
      </>
    );
  }

  const isFullBleedMap =
    activeTab === 'transport' &&
    (state.currentPage === 'liveTracking' ||
      (user?.role === 'customer' && !['driverAssigned', 'payment'].includes(state.currentPage)));

  return (
    <AppLayout
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onOpenPasswordReset={() => setIsResetOpen(true)}
      fullBleed={isFullBleedMap}
    >
      <PageErrorBoundary
        resetKey={`${user?.id || 'anon'}:${activeTab}:${state.currentPage}`}
        onRecover={() => {
          dispatch({ type: 'SET_PAGE', payload: user?.role === 'driver' ? 'driverHome' : 'customerPortal' });
          setActiveTab(user?.role === 'admin' ? 'analytics' : 'transport');
        }}
      >
        <MainContent
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onOpenPasswordReset={() => setIsResetOpen(true)}
        />
      </PageErrorBoundary>
      <PasswordResetModal isOpen={isResetOpen} onClose={() => setIsResetOpen(false)} />
    </AppLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppProvider>
        <AuthenticatedApp />
      </AppProvider>
    </AuthProvider>
  );
}
