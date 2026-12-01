import { ShieldAlert, Loader2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import AuthPage from '../../pages/AuthPage.jsx';

/**
 * ProtectedRoute guard verifying authenticated HttpOnly cookie session
 * and optional allowedRoles authorization before rendering child views.
 */
export default function ProtectedRoute({ allowedRoles = null, children, onOpenPasswordReset }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-[240px] items-center justify-center p-6 text-slate-600">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
          <span>Checking session authentication...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onOpenPasswordReset={onOpenPasswordReset} />;
  }

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return (
      <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center text-xs text-red-700 max-w-md mx-auto my-8">
        <ShieldAlert className="w-6 h-6 text-red-600 mx-auto mb-2" />
        <p className="font-bold text-sm mb-1">Access Forbidden</p>
        <p>Your account role ({user.role}) does not have permission to view this section.</p>
      </div>
    );
  }

  return children;
}
