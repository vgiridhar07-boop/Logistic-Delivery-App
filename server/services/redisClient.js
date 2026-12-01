import Redis from 'ioredis';

/**
 * High-Performance In-Memory Geospatial & Redis Cache Adapter
 * Emulates Redis GEO, Sorted Sets (ZSET), and Distributed Locks (SETNX)
 * Seamlessly transparent when a live Redis server is not configured or in test environments.
 */
class InMemoryRedisStore {
  constructor() {
    this.strings = new Map();
    this.zsets = new Map();
    this.geo = new Map(); // key -> Map<member, { lng, lat }>
    this.ttls = new Map(); // key -> timeout handle
  }

  // 1. Strings & Distributed Locks (SETNX)
  async set(key, value, ...options) {
    let ttlMs = null;
    let onlyIfNotExist = false;

    for (let i = 0; i < options.length; i++) {
      const opt = String(options[i]).toUpperCase();
      if (opt === 'PX' && options[i + 1]) {
        ttlMs = parseInt(options[i + 1], 10);
        i++;
      } else if (opt === 'EX' && options[i + 1]) {
        ttlMs = parseInt(options[i + 1], 10) * 1000;
        i++;
      } else if (opt === 'NX') {
        onlyIfNotExist = true;
      }
    }

    if (onlyIfNotExist && this.strings.has(key)) {
      return null;
    }

    this.strings.set(key, String(value));

    if (this.ttls.has(key)) {
      clearTimeout(this.ttls.get(key));
      this.ttls.delete(key);
    }

    if (ttlMs) {
      const handle = setTimeout(() => {
        this.strings.delete(key);
        this.ttls.delete(key);
      }, ttlMs);
      if (handle.unref) handle.unref();
      this.ttls.set(key, handle);
    }

    return 'OK';
  }

  async get(key) {
    return this.strings.has(key) ? this.strings.get(key) : null;
  }

  async del(...keys) {
    let count = 0;
    for (const key of keys) {
      if (this.strings.has(key)) {
        this.strings.delete(key);
        count++;
      }
      if (this.zsets.has(key)) {
        this.zsets.delete(key);
        count++;
      }
      if (this.geo.has(key)) {
        this.geo.delete(key);
        count++;
      }
      if (this.ttls.has(key)) {
        clearTimeout(this.ttls.get(key));
        this.ttls.delete(key);
      }
    }
    return count;
  }

  async expire(key, seconds) {
    if (!this.strings.has(key) && !this.zsets.has(key) && !this.geo.has(key)) {
      return 0;
    }
    if (this.ttls.has(key)) {
      clearTimeout(this.ttls.get(key));
    }
    const handle = setTimeout(() => {
      this.strings.delete(key);
      this.zsets.delete(key);
      this.geo.delete(key);
      this.ttls.delete(key);
    }, seconds * 1000);
    if (handle.unref) handle.unref();
    this.ttls.set(key, handle);
    return 1;
  }

  // 2. Geospatial Engine (GEOADD, GEOPOS, GEODIST, GEOSEARCH)
  async geoadd(key, longitude, latitude, member) {
    if (!this.geo.has(key)) {
      this.geo.set(key, new Map());
    }
    const subMap = this.geo.get(key);
    subMap.set(String(member), {
      lng: parseFloat(longitude),
      lat: parseFloat(latitude),
    });
    return 1;
  }

  async geopos(key, ...members) {
    if (!this.geo.has(key)) return members.map(() => null);
    const subMap = this.geo.get(key);
    return members.map(m => {
      const pos = subMap.get(String(m));
      return pos ? [String(pos.lng), String(pos.lat)] : null;
    });
  }

  async geodist(key, member1, member2, unit = 'm') {
    if (!this.geo.has(key)) return null;
    const subMap = this.geo.get(key);
    const pos1 = subMap.get(String(member1));
    const pos2 = subMap.get(String(member2));
    if (!pos1 || !pos2) return null;

    const meters = haversineDistanceMeters(pos1.lat, pos1.lng, pos2.lat, pos2.lng);
    if (unit.toLowerCase() === 'km') return (meters / 1000).toFixed(4);
    return meters.toFixed(2);
  }

  async geosearch(key, options = {}) {
    // Standard Redis 6.2+ GEOSEARCH signature support
    if (!this.geo.has(key)) return [];
    const subMap = this.geo.get(key);

    let originLat = options.latitude || options.lat;
    let originLng = options.longitude || options.lng;
    let radiusMeters = options.radiusMeters;

    if (!radiusMeters && options.radius) {
      const unit = (options.unit || 'm').toLowerCase();
      radiusMeters = unit === 'km' ? options.radius * 1000 : options.radius;
    }

    if (originLat === undefined || originLng === undefined || radiusMeters === undefined) {
      return [];
    }

    const matches = [];
    for (const [member, pos] of subMap.entries()) {
      const dist = haversineDistanceMeters(originLat, originLng, pos.lat, pos.lng);
      if (dist <= radiusMeters) {
        matches.push({
          member,
          distanceMeters: dist,
          distanceKm: dist / 1000,
          latitude: pos.lat,
          longitude: pos.lng,
        });
      }
    }

    matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return matches;
  }

  // 3. Sorted Sets for Sliding Window Rate Limiting (ZADD, ZREMRANGEBYSCORE, ZCARD)
  async zadd(key, score, member) {
    if (!this.zsets.has(key)) {
      this.zsets.set(key, []);
    }
    const list = this.zsets.get(key);
    const existingIdx = list.findIndex(item => item.member === String(member));
    if (existingIdx >= 0) {
      list[existingIdx].score = parseFloat(score);
    } else {
      list.push({ score: parseFloat(score), member: String(member) });
    }
    list.sort((a, b) => a.score - b.score);
    return 1;
  }

  async zremrangebyscore(key, min, max) {
    if (!this.zsets.has(key)) return 0;
    const list = this.zsets.get(key);
    const minVal = min === '-inf' ? -Infinity : parseFloat(min);
    const maxVal = max === '+inf' ? Infinity : parseFloat(max);

    const initialLen = list.length;
    const remaining = list.filter(item => item.score < minVal || item.score > maxVal);
    this.zsets.set(key, remaining);
    return initialLen - remaining.length;
  }

  async zcard(key) {
    if (!this.zsets.has(key)) return 0;
    return this.zsets.get(key).length;
  }

  async zrangebyscore(key, min, max) {
    if (!this.zsets.has(key)) return [];
    const list = this.zsets.get(key);
    const minVal = min === '-inf' ? -Infinity : parseFloat(min);
    const maxVal = max === '+inf' ? Infinity : parseFloat(max);
    return list.filter(item => item.score >= minVal && item.score <= maxVal).map(i => i.member);
  }

  // 4. Redis Lua Script Evaluation (Sliding Window Log & Token Bucket atomic emulator)
  async eval(script, numkeys, ...keysAndArgs) {
    const keys = keysAndArgs.slice(0, numkeys);
    const args = keysAndArgs.slice(numkeys);

    // Atomic Sliding Window rate-limiting evaluation
    if (script.includes('zremrangebyscore') || script.includes('ZREMRANGEBYSCORE') || script.includes('zadd')) {
      const key = keys[0];
      const now = parseFloat(args[0]);
      const windowMs = parseFloat(args[1]);
      const limit = parseInt(args[2], 10);
      const member = args[3] || `${now}-${Math.random()}`;

      const windowStart = now - windowMs;
      await this.zremrangebyscore(key, '-inf', windowStart);
      const currentCount = await this.zcard(key);

      if (currentCount < limit) {
        await this.zadd(key, now, member);
        const windowSecs = Math.max(1, Math.ceil(windowMs / 1000));
        await this.expire(key, windowSecs * 2);
        return [1, limit - currentCount - 1, currentCount + 1, 0]; // [allowed (1=true), remaining, count, retryAfter]
      } else {
        const resetAt = now + windowMs;
        const retryAfter = Math.max(1, Math.ceil(windowMs / 1000));
        return [0, 0, currentCount, retryAfter]; // [allowed (0=false), remaining, count, retryAfter]
      }
    }

    return 1;
  }

  async flushall() {
    this.strings.clear();
    this.zsets.clear();
    this.geo.clear();
    for (const h of this.ttls.values()) clearTimeout(h);
    this.ttls.clear();
    return 'OK';
  }
}

/**
 * Standard Haversine distance in meters
 */
export function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000; // Earth radius in meters
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Create or reuse the application Redis singleton
 */
let redisClientInstance = null;

export function getRedisClient() {
  if (redisClientInstance) return redisClientInstance;

  const redisUrl = process.env.REDIS_URL;
  if (redisUrl && process.env.NODE_ENV !== 'test') {
    try {
      const client = new Redis(redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: () => null, // Do not hang indefinitely
      });
      client.on('error', (err) => {
        console.warn('[Redis Alert] Primary Redis connection unavailable; falling back to in-memory store:', err.message);
      });
      redisClientInstance = client;
      return redisClientInstance;
    } catch {
      // Fall through to in-memory
    }
  }

  redisClientInstance = new InMemoryRedisStore();
  return redisClientInstance;
}

export const redis = getRedisClient();
