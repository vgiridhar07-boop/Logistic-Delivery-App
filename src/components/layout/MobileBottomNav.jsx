import { Truck, Package, Smartphone, Gauge, BarChart3, Settings, Landmark, Wallet } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';

export default function MobileBottomNav({ activeTab, onSelectTab }) {
  const { user } = useAuth();

  const tabs = user?.role === 'driver'
    ? [
        { id: 'transport', label: 'Driver Hub', icon: Truck },
        { id: 'orders', label: 'Shipments', icon: Package },
        { id: 'earnings', label: 'Earnings', icon: Wallet },
        { id: 'devices', label: 'Devices', icon: Smartphone },
        { id: 'quota', label: 'Quota', icon: Gauge },
      ]
    : user?.role === 'admin'
    ? [
        { id: 'analytics', label: 'Telemetry', icon: BarChart3 },
        { id: 'payments_ops', label: 'Ledger', icon: Landmark },
        { id: 'orders', label: 'All Orders', icon: Package },
        { id: 'devices', label: 'Devices', icon: Smartphone },
        { id: 'quota', label: 'Quota', icon: Gauge },
      ]
    : [
        { id: 'transport', label: 'Transport', icon: Truck },
        { id: 'orders', label: 'Orders', icon: Package },
        { id: 'devices', label: 'Devices', icon: Smartphone },
        { id: 'quota', label: 'Quota', icon: Gauge },
      ];

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-[#E2E8F0] shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 8px)' }}
    >
      <div className="flex items-center justify-around px-2 pt-1.5">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`min-h-[48px] min-w-[48px] flex-1 flex flex-col items-center justify-center gap-1 rounded-[14px] transition-colors duration-120 ease-out cursor-pointer ${
                isActive
                  ? 'text-[#0F172A] font-bold'
                  : 'text-[#475569] hover:text-[#0F172A] font-medium'
              }`}
            >
              <div
                className={`px-2.5 py-1 rounded-full transition-colors ${
                  isActive ? 'bg-[#FFF4E5] border border-[#0F172A]' : ''
                }`}
              >
                <Icon className="w-5 h-5" />
              </div>
              <span className="text-[10px] leading-none tracking-tight">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
