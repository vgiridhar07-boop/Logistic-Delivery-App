import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  MapPin,
  Building2,
  Hotel,
  Hospital,
  GraduationCap,
  Utensils,
  Train,
  ShoppingBag,
  Compass,
  Loader2,
  X,
  Search,
  Navigation,
} from 'lucide-react';
import { LocationSearchService, formatLocationAddress } from '../services/locationSearchService.js';

function getCategoryIconAndStyle(category) {
  switch (category) {
    case 'hospital':
      return {
        icon: Hospital,
        badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
        iconClass: 'text-rose-600',
      };
    case 'hotel':
      return {
        icon: Hotel,
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
        iconClass: 'text-amber-600',
      };
    case 'residential':
      return {
        icon: Building2,
        badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
        iconClass: 'text-blue-600',
      };
    case 'education':
      return {
        icon: GraduationCap,
        badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
        iconClass: 'text-purple-600',
      };
    case 'food':
      return {
        icon: Utensils,
        badgeClass: 'bg-orange-50 text-orange-700 border-orange-200',
        iconClass: 'text-orange-600',
      };
    case 'transit':
      return {
        icon: Train,
        badgeClass: 'bg-cyan-50 text-cyan-700 border-cyan-200',
        iconClass: 'text-cyan-600',
      };
    case 'commercial':
      return {
        icon: ShoppingBag,
        badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        iconClass: 'text-emerald-600',
      };
    case 'landmark':
      return {
        icon: Compass,
        badgeClass: 'bg-yellow-50 text-yellow-800 border-yellow-200',
        iconClass: 'text-yellow-600',
      };
    default:
      return {
        icon: MapPin,
        badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
        iconClass: 'text-slate-500',
      };
  }
}

export default function LocationSearchInput({
  label,
  placeholder = 'Search any building, hotel, hospital, or address...',
  value,
  onSelect,
  disabled = false,
  biasCoords = null, // { lat, lng }
  onLocateMe = null,
  isLocating = false,
  leadingIcon = null,
}) {
  const [query, setQuery] = useState(() =>
    formatLocationAddress(
      typeof value === 'string'
        ? value
        : value?.formattedAddress ?? value?.address ?? value?.displayName ?? value?.name
    )
  );
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [dropdownCoords, setDropdownCoords] = useState({ top: 0, left: 0, width: 0 });

  const inputRef = useRef(null);
  const debounceRef = useRef(null);
  const abortControllerRef = useRef(null);

  // Sync external value changes
  useEffect(() => {
    const formatted = formatLocationAddress(
      typeof value === 'string'
        ? value
        : value?.formattedAddress ?? value?.address ?? value?.displayName ?? value?.name
    );
    if (formatted !== query) {
      setQuery(formatted);
    }
    if (!value) {
      setQuery('');
    }
  }, [value]);

  const updateDropdownPosition = useCallback(() => {
    if (inputRef.current) {
      const rect = inputRef.current.getBoundingClientRect();
      const viewportW = typeof window !== 'undefined' ? window.innerWidth : 390;
      const viewportH = typeof window !== 'undefined' ? window.innerHeight : 844;
      const clampedWidth = Math.min(Math.max(rect.width, 280), Math.max(240, viewportW - 16));
      const clampedLeft = Math.max(8, Math.min(rect.left, viewportW - clampedWidth - 8));
      const availableBelow = Math.max(180, Math.min(360, viewportH - rect.bottom - 16));
      setDropdownCoords({
        top: Math.max(8, rect.bottom + 6),
        left: clampedLeft,
        width: clampedWidth,
        maxHeight: availableBelow,
      });
    }
  }, []);

  useEffect(() => {
    if (showDropdown) {
      updateDropdownPosition();
      window.addEventListener('resize', updateDropdownPosition);
      window.addEventListener('scroll', updateDropdownPosition, true);
      return () => {
        window.removeEventListener('resize', updateDropdownPosition);
        window.removeEventListener('scroll', updateDropdownPosition, true);
      };
    }
  }, [showDropdown, updateDropdownPosition]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, []);

  const executeSearch = useCallback(
    async (searchQuery) => {
      if (!searchQuery || searchQuery.trim().length < 2) {
        setResults([]);
        setShowDropdown(false);
        return;
      }

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setLoading(true);
      try {
        const locations = await LocationSearchService.searchAllEntities(searchQuery, {
          biasLat: biasCoords?.lat,
          biasLng: biasCoords?.lng,
          limit: 10,
          signal: controller.signal,
        });

        setResults(locations);
        setShowDropdown(locations.length > 0);
        setHighlightedIndex(-1);
        updateDropdownPosition();
      } catch (err) {
        if (err.name !== 'AbortError') {
          setResults([]);
          setShowDropdown(false);
        }
      } finally {
        setLoading(false);
      }
    },
    [biasCoords?.lat, biasCoords?.lng, updateDropdownPosition]
  );

  const handleInputChange = (e) => {
    const val = e.target.value;
    setQuery(val);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      executeSearch(val);
    }, 250);
  };

  const handleSelect = async (item, e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }

    setLoading(true);
    setShowDropdown(false);

    try {
      const resolved = await LocationSearchService.resolvePlaceDetails(item);
      if (!resolved) return;
      const lat = parseFloat(String(resolved.lat));
      const lng = parseFloat(String(resolved.lng));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const safeName = formatLocationAddress(resolved.name) || 'Location';
      const safeDisplay = formatLocationAddress(resolved.displayName ?? resolved.display_name, safeName);
      const formatted = formatLocationAddress(
        resolved.formattedAddress ?? resolved.address,
        safeDisplay || safeName
      );
      setQuery(formatted);

      if (onSelect) {
        onSelect({
          placeId: resolved.placeId || resolved.id,
          name: safeName,
          displayName: safeDisplay,
          formattedAddress: formatted,
          address: formatted,
          lat,
          lng,
          category: resolved.category,
          categoryLabel: resolved.categoryLabel,
          source: resolved.source,
        });
      }
    } catch {
      // Preserve current input query if place details resolution fails
    } finally {
      setLoading(false);
    }
  };

  const handleClear = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setQuery('');
    setResults([]);
    setShowDropdown(false);
    if (onSelect) {
      onSelect(null);
    }
    inputRef.current?.focus();
  };

  const handleKeyDown = (e) => {
    if (!showDropdown || results.length === 0) {
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSearch(query);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev < results.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : results.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex >= 0 && highlightedIndex < results.length) {
        handleSelect(results[highlightedIndex], e);
      } else if (results.length > 0) {
        handleSelect(results[0], e);
      }
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
    }
  };

  return (
    <div className="relative w-full">
      {label && <label className="block text-xs font-bold text-slate-700 mb-1">{label}</label>}

      {/* SwiftLoad Search Field Container */}
      <div className="relative flex items-center bg-[#F8FAFC] rounded-[14px] border border-[#E2E8F0] hover:border-[#0F172A] focus-within:bg-white focus-within:border-[#0F172A] transition-colors duration-120 ease-out group">
        <div className="absolute left-3.5 top-1/2 -translate-y-1/2 flex items-center pointer-events-none">
          {leadingIcon ? (
            leadingIcon
          ) : (
            <Search className="w-4 h-4 text-[#475569] group-focus-within:text-[#0F172A] transition-colors" />
          )}
        </div>

        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (results.length > 0) {
              updateDropdownPosition();
              setShowDropdown(true);
            }
          }}
          disabled={disabled}
          placeholder={placeholder}
          className="w-full pl-10 pr-20 py-2.5 rounded-[14px] bg-transparent text-xs sm:text-sm font-semibold text-[#0F172A] placeholder:font-normal placeholder:text-[#475569] focus:outline-none transition-colors truncate"
        />

        {/* Trailing Control Buttons */}
        <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
          {loading && <Loader2 className="w-4 h-4 text-[#FF7A00] animate-spin" />}

          {query && !disabled && (
            <button
              type="button"
              onClick={handleClear}
              className="p-1.5 rounded-[8px] text-[#475569] hover:text-[#0F172A] hover:bg-white transition-colors cursor-pointer"
              title="Clear location"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          {onLocateMe && !disabled && (
            <button
              type="button"
              onClick={onLocateMe}
              disabled={isLocating}
              className="p-1.5 rounded-[8px] bg-[#FFF4E5] border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] transition-colors cursor-pointer"
              title="Use current GPS location"
            >
              {isLocating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Navigation className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* Autocomplete Suggestions Popover via React Portal */}
      {showDropdown &&
        results.length > 0 &&
        createPortal(
          <div
            className="location-suggestions-popover fixed bg-white rounded-[20px] border border-[#E2E8F0] overflow-hidden py-1.5 select-none"
            style={{
              top: `${dropdownCoords.top}px`,
              left: `${dropdownCoords.left}px`,
              width: `${dropdownCoords.width}px`,
              maxHeight: `${dropdownCoords.maxHeight || 360}px`,
              zIndex: 99999,
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-1.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between text-xs font-semibold text-[#475569]">
              <span>Suggestions ({results.length})</span>
              <span className="text-[11px] text-[#0F172A] font-semibold">Verified Places</span>
            </div>

            <ul className="max-h-[320px] overflow-y-auto divide-y divide-[#E2E8F0]">
              {results.map((item, idx) => {
                const { icon: CategoryIcon, badgeClass, iconClass } = getCategoryIconAndStyle(item.category);
                const isHighlighted = idx === highlightedIndex;

                return (
                  <li key={item.id || item.placeId || idx}>
                    <button
                      type="button"
                      onMouseDown={(e) => handleSelect(item, e)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`w-full px-4 py-2.5 flex items-start gap-3 text-left transition-colors cursor-pointer ${
                        isHighlighted ? 'bg-[#FFF4E5]' : 'hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <div className={`mt-0.5 p-2 rounded-xl border flex-shrink-0 shadow-sm ${badgeClass}`}>
                        <CategoryIcon className={`w-4 h-4 ${iconClass}`} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-slate-900 truncate block">
                            {formatLocationAddress(item.name) || 'Location'}
                          </span>
                          {item.categoryLabel && (
                            <span className={`text-[9px] font-semibold px-1.5 py-0.2 rounded-full border ${badgeClass}`}>
                              {item.categoryLabel}
                            </span>
                          )}
                          {item.distanceKm != null && (
                            <span className="ml-auto text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200/60 px-1.5 py-0.2 rounded-full">
                              {item.distanceKm} km
                            </span>
                          )}
                        </div>

                        <span className="text-[11px] text-slate-500 block truncate mt-0.5">
                          {formatLocationAddress(item.address, item.displayName)}
                        </span>

                        {item.lat != null && item.lng != null && (
                          <span className="text-[9px] font-mono text-slate-400 block mt-0.5">
                            {Number(item.lat).toFixed(5)}, {Number(item.lng).toFixed(5)}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>,
          document.body
        )}
    </div>
  );
}
