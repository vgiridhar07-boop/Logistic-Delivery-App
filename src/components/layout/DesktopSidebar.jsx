import { useState } from 'react';
import {
  Truck,
  Package,
  Smartphone,
  Gauge,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  LogOut,
  User,
  ShieldCheck,
  Landmark,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';

export default function DesktopSidebar({ activeTab, onSelectTab }) {
  const { user, logout, quota } = useAuth();
  const [collapsed, setCollapsed] = useState(false);

  const navItems = user?.role === 'driver'
    ? [
        { id: 'transport', label: 'Driver Hub', icon: Truck, shortcut: 'Ctrl+1' },
        { id: 'orders', label: 'Assigned Shipments', icon: Package, shortcut: 'Ctrl+2' },
        { id: 'earnings', label: 'Earnings & Payouts', icon: Wallet, shortcut: 'Ctrl+3' },
        { id: 'devices', label: 'Active Devices', icon: Smartphone, shortcut: 'Ctrl+4' },
        { id: 'quota', label: 'Usage Quota', icon: Gauge, shortcut: 'Ctrl+5' },
      ]
    : user?.role === 'admin'
    ? [
        { id: 'analytics', label: 'Admin Telemetry', icon: BarChart3, shortcut: 'Ctrl+1' },
        { id: 'payments_ops', label: 'Payments & Ledger', icon: Landmark, shortcut: 'Ctrl+2' },
        { id: 'orders', label: 'All Shipments', icon: Package, shortcut: 'Ctrl+3' },
        { id: 'devices', label: 'Active Devices', icon: Smartphone, shortcut: 'Ctrl+4' },
        { id: 'quota', label: 'Usage Quota', icon: Gauge, shortcut: 'Ctrl+5' },
      ]
    : [
        { id: 'transport', label: 'Book Transport', icon: Truck, shortcut: 'Ctrl+1' },
        { id: 'orders', label: 'My Deliveries', icon: Package, shortcut: 'Ctrl+2' },
        { id: 'devices', label: 'Active Devices', icon: Smartphone, shortcut: 'Ctrl+3' },
        { id: 'quota', label: 'Usage Quota', icon: Gauge, shortcut: 'Ctrl+4' },
      ];

  return (
    <aside
      className={`hidden md:flex flex-col bg-[#0F172A] text-slate-300 border-r border-slate-800 transition-all duration-200 select-none ${
        collapsed ? 'w-20' : 'w-64'
      }`}
    >
      {/* Brand Header */}
      <div className="p-4 border-b border-slate-800 flex items-center justify-between">
        {!collapsed && (
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-[10px] bg-[#FF7A00] text-[#0F172A] flex items-center justify-center flex-shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="font-bold text-white text-sm tracking-tight block truncate">
                SwiftLoad
              </span>
              <span className="text-[10px] text-[#FF7A00] font-mono tracking-wider block">
                URBAN LOGISTICS
              </span>
            </div>
          </div>
        )}

        {collapsed && (
          <div className="w-9 h-9 rounded-[10px] bg-[#FF7A00] text-[#0F172A] flex items-center justify-center mx-auto">
            <Truck className="w-5 h-5" />
          </div>
        )}

        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          className="p-1.5 rounded-[8px] text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 p-3 space-y-1.5 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`w-full min-h-[44px] flex items-center gap-3 px-3 py-2.5 rounded-[14px] text-xs font-semibold transition-colors duration-120 ease-out cursor-pointer group ${
                isActive
                  ? 'bg-[#FF7A00] text-[#0F172A] font-bold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              <Icon className={`w-4 h-4 flex-shrink-0 ${isActive ? 'text-[#0F172A]' : 'text-slate-400 group-hover:text-[#FF7A00]'}`} />

              {!collapsed && (
                <div className="flex-1 flex items-center justify-between min-w-0">
                  <span className="truncate">{item.label}</span>
                  <span className={`text-[10px] font-mono ${isActive ? 'text-[#0F172A]/80' : 'text-slate-500 group-hover:text-slate-300'}`}>
                    {item.shortcut}
                  </span>
                </div>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Profile & Quota Summary */}
      <div className="p-3 border-t border-slate-800 bg-slate-950/40">
        {!collapsed && quota && (
          <div className="mb-3 p-2.5 rounded-xl bg-slate-800/50 border border-slate-700/50 text-[11px]">
            <div className="flex items-center justify-between text-slate-400 mb-1">
              <span>Quota Used</span>
              <span className="font-mono text-white font-bold">{quota.percentUsed}%</span>
            </div>
            <div className="w-full bg-slate-700 rounded-full h-1.5 overflow-hidden">
              <div
                className={`h-full ${quota.isExceeded ? 'bg-red-500' : quota.isNearLimit ? 'bg-amber-500' : 'bg-emerald-500'}`}
                style={{ width: `${quota.percentUsed}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          {!collapsed ? (
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-slate-800 text-slate-300 flex items-center justify-center flex-shrink-0">
                <User className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block truncate">
                  {user?.name || 'Authorized User'}
                </span>
                <span className="text-[10px] text-slate-400 block truncate capitalize">
                  {user?.role || 'Customer'}
                </span>
              </div>
            </div>
          ) : (
            <div className="w-8 h-8 rounded-lg bg-slate-800 text-slate-300 flex items-center justify-center mx-auto">
              <User className="w-4 h-4" />
            </div>
          )}

          {!collapsed && (
            <button
              type="button"
              onClick={logout}
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800 transition-colors cursor-pointer"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
