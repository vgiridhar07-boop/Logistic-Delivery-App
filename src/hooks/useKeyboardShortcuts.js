import { useEffect } from 'react';

export function useKeyboardShortcuts(handlers = {}) {
  useEffect(() => {
    function handleKeyDown(e) {
      // Ignore if user is currently typing in an input, textarea, or select
      const activeTag = document.activeElement?.tagName?.toLowerCase();
      const isInput = activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select';

      // 1. Escape key
      if (e.key === 'Escape' && handlers.onEscape) {
        handlers.onEscape();
        return;
      }

      // 2. Ctrl / Cmd shortcuts
      if (e.ctrlKey || e.metaKey) {
        switch (e.key.toLowerCase()) {
          case 'k':
            e.preventDefault();
            if (handlers.onSearch) handlers.onSearch();
            break;
          case '1':
            e.preventDefault();
            if (handlers.onTab1) handlers.onTab1();
            break;
          case '2':
            e.preventDefault();
            if (handlers.onTab2) handlers.onTab2();
            break;
          case '3':
            e.preventDefault();
            if (handlers.onTab3) handlers.onTab3();
            break;
          case '4':
            e.preventDefault();
            if (handlers.onTab4) handlers.onTab4();
            break;
          case '5':
            e.preventDefault();
            if (handlers.onTab5) handlers.onTab5();
            break;
          default:
            break;
        }
      } else if (!isInput && e.key === '/' && handlers.onSearch) {
        e.preventDefault();
        handlers.onSearch();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handlers]);
}
