import { useState, useEffect, useRef, useCallback } from 'react';
import { ApiClient } from '../services/apiClient.js';

const GEO_OPTIONS = {
  enableHighAccuracy: true, // Force GPS / Wi-Fi triangulation over coarse IP
  timeout: 10000,           // 10s max acquisition wait
  maximumAge: 0,            // Never use stale cached coordinates on login
};

/**
 * High-Accuracy Hardware Geolocation Pipeline (Phase 3 Specification)
 * Immediately resolves the user's real physical coordinates on login/mount,
 * reverse-geocodes them to a street address, and maintains live tracking via watchPosition.
 */
export function useLiveGeolocation({ autoStart = true } = {}) {
  const [coords, setCoords] = useState(null); // { lat, lng, accuracy, heading, speed }
  const [addressDetails, setAddressDetails] = useState(null);
  const [status, setStatus] = useState('acquiring'); // 'acquiring' | 'ready' | 'denied' | 'unavailable' | 'timeout'
  const [errorMessage, setErrorMessage] = useState('');
  const watchIdRef = useRef(null);
  const isReverseGeocodingRef = useRef(false);

  // Reverse-geocode coordinates via backend Nominatim proxy
  const reverseGeocode = useCallback(async (lat, lng) => {
    if (isReverseGeocodingRef.current) return;
    isReverseGeocodingRef.current = true;

    try {
      const res = await ApiClient.get(`/api/proxy/reverse?lat=${lat}&lng=${lng}`);
      if (res.success && res.data) {
        setAddressDetails({
          displayName: res.data.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
          locality: res.data.locality || res.data.city || 'Current Area',
          city: res.data.city || res.data.district || '',
          state: res.data.state || '',
          pincode: res.data.pincode || '',
          raw: res.data,
        });
      }
    } catch {
      // Fallback display if reverse geocoder fails
      setAddressDetails({
        displayName: `Live Location (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
        locality: 'Current Location',
        city: '',
        state: '',
        pincode: '',
      });
    } finally {
      isReverseGeocodingRef.current = false;
    }
  }, []);

  const handlePositionSuccess = useCallback((position) => {
    const { latitude, longitude, accuracy, heading, speed } = position.coords;
    const newCoords = {
      lat: latitude,
      lng: longitude,
      accuracy,
      heading: heading || 0,
      speedKmh: speed ? Math.round(speed * 3.6) : 0,
    };

    setCoords(newCoords);
    setStatus('ready');
    setErrorMessage('');

    // Reverse-geocode the first acquired position
    reverseGeocode(latitude, longitude);
  }, [reverseGeocode]);

  const handlePositionError = useCallback((error) => {
    let newStatus = 'unavailable';
    let msg = 'Unable to determine physical device location.';

    if (error.code === error.PERMISSION_DENIED) {
      newStatus = 'denied';
      msg = 'Location access was denied. Please enable location permissions in your browser address bar to use live dispatch.';
    } else if (error.code === error.TIMEOUT) {
      newStatus = 'timeout';
      msg = 'GPS signal acquisition timed out. Retrying high-accuracy fix...';
    } else if (error.code === error.POSITION_UNAVAILABLE) {
      newStatus = 'unavailable';
      msg = 'Hardware GPS is currently unavailable on this device or network.';
    }

    setStatus(newStatus);
    setErrorMessage(msg);
  }, []);

  const acquireLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setStatus('unavailable');
      setErrorMessage('Geolocation is not supported by this browser environment.');
      return;
    }

    setStatus('acquiring');
    setErrorMessage('');

    // 1. One-time initial acquisition
    navigator.geolocation.getCurrentPosition(
      handlePositionSuccess,
      handlePositionError,
      GEO_OPTIONS
    );

    // 2. Continuous high-accuracy live tracking
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      handlePositionSuccess,
      handlePositionError,
      GEO_OPTIONS
    );
  }, [handlePositionSuccess, handlePositionError]);

  useEffect(() => {
    if (autoStart) {
      acquireLocation();
    }

    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [autoStart, acquireLocation]);

  return {
    coords,
    addressDetails,
    status,
    errorMessage,
    isReady: status === 'ready' && coords !== null,
    isAcquiring: status === 'acquiring',
    isDenied: status === 'denied',
    retry: acquireLocation,
  };
}

