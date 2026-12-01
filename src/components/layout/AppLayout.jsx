import DesktopSidebar from './DesktopSidebar.jsx';
import MobileBottomNav from './MobileBottomNav.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApp } from '../../context/AppContext.jsx';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts.js';
import { Gauge, ShieldCheck, Search, KeyRound, X } from 'lucide-react';

export default function AppLayout({
  activeTab,
  onSelectTab,
  children,
  onOpenPasswordReset,
  fullBleed = false,
}) {
  const { user, quota } = useAuth();
  const { state, dispatch } = useApp();
  const searchQuery = state.globalSearchQuery || '';

  // Register desktop power keyboard shortcuts
  useKeyboardShortcuts({
    onTab1: () => onSelectTab('transport'),
    onTab2: () => onSelectTab('orders'),
    onTab3: () => onSelectTab('devices'),
    onTab4: () => onSelectTab('quota'),
    onTab5: () => user?.role === 'admin' && onSelectTab('analytics'),
    onSearch: () => {
      document.getElementById('global-search-input')?.focus();
    },
  });

  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-[#F8FAFC]">
      {/* 1. Desktop & Tablet Sidebar (>= 768px) */}
      <DesktopSidebar activeTab={activeTab} onSelectTab={onSelectTab} />

      {/* 2. Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top App Bar */}
        <header className="bg-white border-b border-[#E2E8F0] px-4 py-2.5 flex items-center justify-between gap-4 z-20 flex-shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {/* Global Search Bar with keyboard shortcut hint */}
            <div className="relative max-w-xs w-full hidden sm:block">
              <Search className="w-4 h-4 text-[#475569] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="global-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  dispatch({ type: 'SET_GLOBAL_SEARCH', payload: val });
                  if (val.trim() && activeTab !== 'orders' && activeTab !== 'payments_ops') {
                    onSelectTab('orders');
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    onSelectTab('orders');
                  } else if (e.key === 'Escape' && searchQuery) {
                    e.preventDefault();
                    dispatch({ type: 'SET_GLOBAL_SEARCH', payload: '' });
                  }
                }}
                placeholder="Filter orders or routes... (Press /)"
                className="w-full bg-[#F8FAFC] border border-[#E2E8F0] rounded-[14px] py-1.5 pl-9 pr-14 text-xs text-[#0F172A] placeholder:text-[#475569] focus:bg-white focus:border-[#0F172A] focus:outline-none transition-colors"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => dispatch({ type: 'SET_GLOBAL_SEARCH', payload: '' })}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#475569] hover:text-[#0F172A] cursor-pointer"
                  aria-label="Clear search filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[#475569] border border-[#E2E8F0] rounded px-1">
                  /
                </span>
              )}
            </div>

            <div className="sm:hidden font-bold text-sm text-[#0F172A] tracking-tight">
              SwiftLoad
            </div>
          </div>

          {/* Top Right Actions */}
          <div className="flex items-center gap-2">
            {quota && (
              <button
                type="button"
                onClick={() => onSelectTab('quota')}
                className={`hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${quota.isExceeded
                  ? 'bg-red-50 text-[#EF4444] border-[#EF4444]'
                  : quota.isNearLimit
                    ? 'bg-[#FFF4E5] text-[#0F172A] border-[#FF7A00]'
                    : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-[#0F172A]'
                  }`}
                title="View your API quota usage"
              >
                <Gauge className="w-3.5 h-3.5 text-[#FF7A00]" />
                <span>{quota.percentUsed}% Quota</span>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenPasswordReset}
              className="p-2 rounded-[12px] text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC] border border-transparent hover:border-[#E2E8F0] transition-colors cursor-pointer"
              title="Reset Password"
            >
              <KeyRound className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-xs font-semibold text-[#0F172A]">
              <span className={`w-2 h-2 rounded-full ${user?.role === 'admin' ? 'bg-[#FF7A00]' : user?.role === 'driver' ? 'bg-[#10B981]' : 'bg-[#0F172A]'}`} />
              <span>
                {user?.role === 'admin' ? 'Admin Console' : user?.role === 'driver' ? 'Driver Partner' : 'Customer Portal'}
              </span>
            </div>
          </div>
        </header>

        {/* Scrollable Main Body */}
        <main
          className={
            fullBleed
              ? 'flex-1 relative min-h-0 overflow-hidden pb-16 md:pb-0'
              : 'flex-1 overflow-y-auto pb-20 md:pb-6'
          }
        >
          <div className={fullBleed ? 'w-full h-full' : 'max-w-7xl mx-auto p-3 sm:p-6'}>
            {children}
          </div>
        </main>
      </div>

      {/* 3. Mobile Bottom Navigation (< 768px with safe-area padding) */}
      <MobileBottomNav activeTab={activeTab} onSelectTab={onSelectTab} />
    </div>
  );
}
