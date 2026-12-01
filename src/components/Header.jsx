import { ArrowLeft } from 'lucide-react';

export default function Header({ title, subtitle, onBack, showBack = true }) {
  return (
    <header className="bg-gradient-to-r from-blue-600 to-indigo-700 text-white shadow-lg">
      <div className="flex items-center px-4 py-3">
        {showBack && onBack && (
          <button
            onClick={onBack}
            className="mr-3 flex h-9 w-9 items-center justify-center rounded-full transition-colors hover:bg-white/20 active:bg-white/30"
            aria-label="Go back"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
        )}

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold leading-tight">{title}</h1>
          {subtitle && (
            <p className="truncate text-sm leading-tight text-blue-100">
              {subtitle}
            </p>
          )}
        </div>
      </div>
    </header>
  );
}
