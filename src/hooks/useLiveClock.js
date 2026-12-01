import { useState, useEffect, useRef, useCallback } from 'react';
import { ApiClient } from '../services/apiClient.js';

/**
 * Drift-Free Real-Time Clock Hook (Phase 4 Specification)
 * Synchronizes against server UTC timestamp and ticks on exact millisecond boundaries.
 * Automatically recovers from background tab throttling via visibilitychange and focus events.
 */
export function useLiveClock() {
  const [now, setNow] = useState(() => new Date());
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const [isSynced, setIsSynced] = useState(false);
  const timerRef = useRef(null);

  // Detect real IANA timezone
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';

  // Fetch server UTC time for drift offset calculation
  const syncServerTime = useCallback(async () => {
    try {
      const clientReqTime = Date.now();
      const res = await ApiClient.get('/api/time');
      const clientRecvTime = Date.now();
      const roundTripMs = clientRecvTime - clientReqTime;

      if (res.success && res.timestampMs) {
        // Estimated server time at response arrival
        const estimatedServerNow = res.timestampMs + Math.round(roundTripMs / 2);
        const offset = estimatedServerNow - clientRecvTime;
        setServerOffsetMs(offset);
        setIsSynced(true);
      }
    } catch {
      // If server time endpoint is unreachable, fallback to client system clock with 0 offset
      setServerOffsetMs(0);
      setIsSynced(true);
    }
  }, []);

  // Drift-corrected tick scheduler aligned to next exact second
  const scheduleNextTick = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    const currentEpoch = Date.now() + serverOffsetMs;
    setNow(new Date(currentEpoch));

    // Calculate exact milliseconds until the next second boundary
    const delay = 1000 - (Date.now() % 1000);
    timerRef.current = setTimeout(() => {
      scheduleNextTick();
    }, delay);
  }, [serverOffsetMs]);

  useEffect(() => {
    syncServerTime();
  }, [syncServerTime]);

  useEffect(() => {
    scheduleNextTick();

    // Instant recovery when returning to tab or unlocking device
    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        const currentEpoch = Date.now() + serverOffsetMs;
        setNow(new Date(currentEpoch));
        scheduleNextTick();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
    };
  }, [scheduleNextTick, serverOffsetMs]);

  // Formatted display strings
  const formattedTime = new Intl.DateTimeFormat(undefined, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(now);

  const formattedDate = new Intl.DateTimeFormat(undefined, {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(now);

  /**
   * Dynamically calculates Estimated Time of Arrival (ETA)
   * Formula: Current Synchronized Time + Remaining Route Duration (seconds)
   */
  const computeLiveEta = useCallback(
    (durationSeconds) => {
      if (!durationSeconds || durationSeconds <= 0) return null;
      const arrivalEpoch = now.getTime() + durationSeconds * 1000;
      const arrivalDate = new Date(arrivalEpoch);

      const arrivalTimeStr = new Intl.DateTimeFormat(undefined, {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(arrivalDate);

      const remainingMins = Math.max(1, Math.round(durationSeconds / 60));
      return {
        arrivalTimeStr,
        remainingMinutes: remainingMins,
        arrivalIso: arrivalDate.toISOString(),
        formattedEta: `${arrivalTimeStr} (${remainingMins} min${remainingMins > 1 ? 's' : ''})`,
      };
    },
    [now, timeZone]
  );

  return {
    now,
    nowMs: now.getTime(),
    timeZone,
    formattedTime,
    formattedDate,
    isSynced,
    computeLiveEta,
  };
}

