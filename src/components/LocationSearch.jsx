import { useState, useRef, useEffect, useCallback } from 'react';
import { MapPin, Loader2, X, Search, Building2, Map, Hash } from 'lucide-react';
import { searchLocations } from '../services/locationApi.js';
import { LocationSearchService, formatLocationAddress } from '../services/locationSearchService.js';

export default function LocationSearch({
  label,
  placeholder = 'Search by city, town, locality, or 6-digit PIN code...',
  value,
  onSelect,
  disabled = false,
  selectedState = '',
  selectedDistrict = '',
  districtHint = '',
  countryCode = 'in',
}) {
  const [query, setQuery] = useState(() =>
    formatLocationAddress(value?.address ?? value?.display_name ?? value?.name)
  );
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [error, setError] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const debounceRef = useRef(null);
  const containerRef = useRef(null);

  // Sync external value changes into the input
  useEffect(() => {
    const nextQuery = formatLocationAddress(value?.address ?? value?.display_name ?? value?.name);
    if (nextQuery && nextQuery !== query) {
      setQuery(nextQuery);
    } else if (!value) {
      setQuery('');
    }
  }, [value]);

  // Close dropdown on outside click
  useEffect(() => {
    function handleClickOutside(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setShowDropdown(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const executeSearch = useCallback(
    async (searchQuery) => {
      const q = searchQuery ? searchQuery.trim() : '';
      if (!q || q.length < 2) {
        setResults([]);
        setShowDropdown(false);
        return;
      }

      setLoading(true);
      setError('');
      try {
        let data = await LocationSearchService.searchAllEntities(q, { limit: 12 });
        if (!data || data.length === 0) {
          data = await searchLocations(q, selectedState, selectedDistrict);
        }
        setResults(data);
        setShowDropdown(data.length > 0);
        setSelectedIndex(-1);
        if (data.length === 0) {
          setError(`No locations found matching "${q}". Try another locality or PIN code.`);
        }
      } catch (err) {
        setError('Error searching locations. Please try again.');
        setResults([]);
        setShowDropdown(false);
      } finally {
        setLoading(false);
      }
    },
    [selectedState, selectedDistrict]
  );

  const handleInputChange = (e) => {
    const val = e.target.value;
    setQuery(val);
    setError('');

    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    debounceRef.current = setTimeout(() => {
      executeSearch(val);
    }, 350);
  };

  const handleSelect = (item) => {
    const lat = parseFloat(item.lat);
    const lng = parseFloat(item.lng ?? item.lon);
    const safeName = formatLocationAddress(item.name) || 'Location';
    const fallbackAddr = [safeName, item.district_name, item.state_name].filter(Boolean).join(', ');
    const formattedAddress = formatLocationAddress(item.address, item.display_name || fallbackAddr);

    const locationObj = {
      address: formattedAddress,
      lat: isNaN(lat) ? null : lat,
      lng: isNaN(lng) ? null : lng,
      lon: isNaN(lng) ? null : lng,
      name: safeName,
      district: formatLocationAddress(item.district_name ?? item.district),
      state: formatLocationAddress(item.state_name ?? item.state),
      pincode: item.pincode,
      type: item.type
    };

    setQuery(formattedAddress);
    setResults([]);
    setShowDropdown(false);
    onSelect(locationObj);
  };

  const handleClear = () => {
    setQuery('');
    setResults([]);
    setShowDropdown(false);
    setError('');
    onSelect({ address: '', lat: null, lng: null });
  };

  const handleKeyDown = (e) => {
    if (!showDropdown || results.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev < results.length - 1 ? prev + 1 : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : results.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedIndex >= 0 && selectedIndex < results.length) {
        handleSelect(results[selectedIndex]);
      }
    } else if (e.key === 'Escape') {
      setShowDropdown(false);
    }
  };

  // Helper for result icon & badges
  const renderBadge = (item) => {
    const type = (item.type || '').toLowerCase();
    if (type === 'state' || type === 'ut') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-purple-50 px-1.5 py-0.5 text-[11px] font-medium text-purple-700 border border-purple-200">
          <Map className="h-3 w-3" /> State / UT
        </span>
      );
    }
    if (type === 'district') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 border border-amber-200">
          <Building2 className="h-3 w-3" /> District
        </span>
      );
    }
    if (item.pincode || type === 'pincode') {
      return (
        <span className="inline-flex items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700 border border-blue-200">
          <Hash className="h-3 w-3" /> PIN {item.pincode || ''}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200">
        <MapPin className="h-3 w-3" /> Locality
      </span>
    );
  };

  return (
    <div ref={containerRef} className="relative w-full">
      {label && (
        <label className="mb-1.5 block text-sm font-semibold text-gray-700">
          {label}
        </label>
      )}

      <div className="relative">
        <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3">
          <Search className="h-4 w-4 text-gray-400" />
        </div>

        <input
          type="text"
          value={query}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (results.length > 0) setShowDropdown(true);
          }}
          placeholder={placeholder}
          disabled={disabled}
          className={`w-full rounded-xl border border-gray-300 py-2.5 pl-10 pr-10 text-sm transition-all shadow-sm
            placeholder:text-gray-400
            focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20
            disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-500
          `}
        />

        {/* Right side: spinner or clear button */}
        <div className="absolute inset-y-0 right-0 flex items-center pr-3">
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
          ) : query.length > 0 && !disabled ? (
            <button
              type="button"
              onClick={handleClear}
              className="rounded p-0.5 text-gray-400 transition-colors hover:text-gray-600 cursor-pointer"
              aria-label="Clear location"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>

      {error && <p className="mt-1 text-xs text-amber-600 font-medium">{error}</p>}

      {/* Dropdown Results */}
      {showDropdown && results.length > 0 && (
        <ul className="absolute left-0 right-0 z-50 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl">
          {results.map((result, index) => (
            <li key={result.id || `${result.name}-${result.pincode}-${index}`}>
              <button
                type="button"
                onClick={() => handleSelect(result)}
                className={`flex w-full items-start justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${selectedIndex === index ? 'bg-blue-50 ring-1 ring-blue-300' : 'hover:bg-slate-50'
                  }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-blue-500" />
                  <div className="min-w-0">
                    <span className="font-semibold text-sm text-gray-800 block truncate">
                      {formatLocationAddress(result.name) || 'Location'}
                    </span>
                    <span className="text-xs text-gray-500 block truncate">
                      {[result.district_name, result.state_name]
                        .map((v) => formatLocationAddress(v))
                        .filter(Boolean)
                        .join(', ') || formatLocationAddress(result.address)}
                    </span>
                  </div>
                </div>
                <div className="flex-shrink-0 pt-0.5">
                  {renderBadge(result)}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
