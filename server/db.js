import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { STATES_AND_UTS, DISTRICTS_BY_STATE, SEED_PLACES } from './data/indiaData.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DB_PATH = path.join(__dirname, 'india_locations.db');

export class LocationDatabase {
  constructor(dbPath = DB_PATH) {
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
    this.seedInitialData();
  }

  initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS states (
        id INTEGER PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        code TEXT NOT NULL,
        type TEXT NOT NULL,
        capital TEXT,
        lat REAL,
        lng REAL
      );

      CREATE TABLE IF NOT EXISTS districts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        state_name TEXT NOT NULL,
        lat REAL,
        lng REAL,
        UNIQUE(name, state_name)
      );

      CREATE TABLE IF NOT EXISTS places (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        district_name TEXT NOT NULL,
        state_name TEXT NOT NULL,
        type TEXT NOT NULL,
        pincode TEXT,
        lat REAL,
        lng REAL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(name, district_name, state_name, pincode)
      );

      CREATE TABLE IF NOT EXISTS pincodes_cache (
        pincode TEXT NOT NULL,
        office_name TEXT NOT NULL,
        district TEXT NOT NULL,
        state TEXT NOT NULL,
        taluk TEXT,
        division TEXT,
        delivery_status TEXT,
        lat REAL,
        lng REAL,
        raw_json TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (pincode, office_name)
      );

      CREATE INDEX IF NOT EXISTS idx_districts_state ON districts(state_name);
      CREATE INDEX IF NOT EXISTS idx_places_state_dist ON places(state_name, district_name);
      CREATE INDEX IF NOT EXISTS idx_places_name ON places(name);
      CREATE INDEX IF NOT EXISTS idx_places_pincode ON places(pincode);
      CREATE INDEX IF NOT EXISTS idx_pincode_cache_pincode ON pincodes_cache(pincode);
      CREATE INDEX IF NOT EXISTS idx_pincode_cache_district ON pincodes_cache(district);
    `);
  }

  seedInitialData() {
    // 1. Seed States & UTs
    const stateCount = this.db.prepare('SELECT count(*) as count FROM states').get().count;
    if (stateCount === 0) {
      const insertState = this.db.prepare(`
        INSERT OR IGNORE INTO states (id, name, code, type, capital, lat, lng)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const st of STATES_AND_UTS) {
        insertState.run(st.id, st.name, st.code, st.type, st.capital, st.lat, st.lng);
      }
    }

    // 2. Seed Districts
    const districtCount = this.db.prepare('SELECT count(*) as count FROM districts').get().count;
    if (districtCount === 0) {
      const insertDistrict = this.db.prepare(`
        INSERT OR IGNORE INTO districts (name, state_name, lat, lng)
        VALUES (?, ?, ?, ?)
      `);
      for (const [stateName, distList] of Object.entries(DISTRICTS_BY_STATE)) {
        const stateMeta = STATES_AND_UTS.find(s => s.name === stateName);
        for (const dist of distList) {
          insertDistrict.run(dist, stateName, stateMeta?.lat || null, stateMeta?.lng || null);
        }
      }
    }

    // 3. Seed Places & District Headquarters
    const placeCount = this.db.prepare('SELECT count(*) as count FROM places').get().count;
    if (placeCount === 0) {
      const insertPlace = this.db.prepare(`
        INSERT OR IGNORE INTO places (name, district_name, state_name, type, pincode, lat, lng)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      // Add seed places from curated list
      for (const p of SEED_PLACES) {
        insertPlace.run(p.name, p.district, p.state, p.type, p.pincode, p.lat, p.lng);
      }

      // Ensure every district has a base town entry as fallback
      for (const [stateName, distList] of Object.entries(DISTRICTS_BY_STATE)) {
        const stateMeta = STATES_AND_UTS.find(s => s.name === stateName);
        for (const dist of distList) {
          insertPlace.run(
            `${dist} City Center`,
            dist,
            stateName,
            'town',
            null,
            stateMeta?.lat || 20.5937,
            stateMeta?.lng || 78.9629
          );
        }
      }
    }
  }

  getAllStates() {
    return this.db.prepare('SELECT * FROM states ORDER BY name ASC').all();
  }

  getStateByName(name) {
    return this.db.prepare('SELECT * FROM states WHERE LOWER(name) = LOWER(?)').get(name);
  }

  getDistricts(stateName = null) {
    if (stateName) {
      return this.db.prepare('SELECT * FROM districts WHERE LOWER(state_name) = LOWER(?) ORDER BY name ASC').all(stateName);
    }
    return this.db.prepare('SELECT * FROM districts ORDER BY state_name ASC, name ASC').all();
  }

  getPlaces(stateName = null, districtName = null) {
    if (stateName && districtName) {
      return this.db.prepare(`
        SELECT * FROM places 
        WHERE LOWER(state_name) = LOWER(?) AND LOWER(district_name) = LOWER(?)
        ORDER BY name ASC
      `).all(stateName, districtName);
    }
    if (stateName) {
      return this.db.prepare(`
        SELECT * FROM places 
        WHERE LOWER(state_name) = LOWER(?)
        ORDER BY name ASC
      `).all(stateName);
    }
    return this.db.prepare('SELECT * FROM places ORDER BY name ASC LIMIT 100').all();
  }

  searchLocations(query, stateName = null, districtName = null, limit = 25) {
    if (!query || query.trim().length === 0) {
      return [];
    }

    const cleanQuery = query.trim().toLowerCase();
    const isPincode = /^\d{2,6}$/.test(cleanQuery);
    const pattern = `%${cleanQuery}%`;

    const results = [];
    const seen = new Set();

    // 1. If it's a pincode query or contains numbers, check pincodes_cache first
    if (isPincode) {
      const pinMatches = this.db.prepare(`
        SELECT pincode, office_name as name, district as district_name, state as state_name, 
               'pincode' as type, lat, lng 
        FROM pincodes_cache 
        WHERE pincode LIKE ? OR LOWER(office_name) LIKE ?
        LIMIT ?
      `).all(`${cleanQuery}%`, pattern, limit);

      for (const m of pinMatches) {
        const key = `${m.name}|${m.district_name}|${m.state_name}|${m.pincode}`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push(m);
        }
      }
    }

    // 2. Query places table
    let placeSql = `
      SELECT id, name, district_name, state_name, type, pincode, lat, lng 
      FROM places 
      WHERE (LOWER(name) LIKE ? OR LOWER(pincode) LIKE ?)
    `;
    const params = [pattern, pattern];

    if (stateName) {
      placeSql += ' AND LOWER(state_name) = LOWER(?)';
      params.push(stateName);
    }
    if (districtName) {
      placeSql += ' AND LOWER(district_name) = LOWER(?)';
      params.push(districtName);
    }

    placeSql += ' ORDER BY CASE WHEN LOWER(name) = ? THEN 1 WHEN LOWER(name) LIKE ? THEN 2 ELSE 3 END, name ASC LIMIT ?';
    params.push(cleanQuery, `${cleanQuery}%`, limit);

    const placeMatches = this.db.prepare(placeSql).all(...params);
    for (const p of placeMatches) {
      const key = `${p.name}|${p.district_name}|${p.state_name}|${p.pincode || ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push(p);
      }
    }

    // 3. Query districts table if query might be a district name
    let distSql = `
      SELECT name, state_name, 'district' as type, lat, lng 
      FROM districts 
      WHERE LOWER(name) LIKE ?
    `;
    const distParams = [pattern];
    if (stateName) {
      distSql += ' AND LOWER(state_name) = LOWER(?)';
      distParams.push(stateName);
    }
    distSql += ' LIMIT 10';
    const distMatches = this.db.prepare(distSql).all(...distParams);
    for (const d of distMatches) {
      const key = `${d.name}|${d.name}|${d.state_name}|`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          name: `${d.name} (District)`,
          district_name: d.name,
          state_name: d.state_name,
          type: 'district',
          pincode: null,
          lat: d.lat,
          lng: d.lng
        });
      }
    }

    // 4. Query states table
    if (!stateName && cleanQuery.length >= 3) {
      const stateMatches = this.db.prepare(`
        SELECT name, type, capital, lat, lng 
        FROM states 
        WHERE LOWER(name) LIKE ?
        LIMIT 5
      `).all(pattern);
      for (const s of stateMatches) {
        const key = `${s.name}||${s.name}|`;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            name: `${s.name} (${s.type === 'ut' ? 'Union Territory' : 'State'})`,
            district_name: s.capital || '',
            state_name: s.name,
            type: s.type,
            pincode: null,
            lat: s.lat,
            lng: s.lng
          });
        }
      }
    }

    return results.slice(0, limit);
  }

  getCachedPincode(pincode) {
    return this.db.prepare(`
      SELECT * FROM pincodes_cache WHERE pincode = ?
    `).all(pincode);
  }

  savePincodeRecords(pincode, offices) {
    if (!Array.isArray(offices) || offices.length === 0) return;

    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO pincodes_cache 
      (pincode, office_name, district, state, taluk, division, delivery_status, lat, lng, raw_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertPlace = this.db.prepare(`
      INSERT OR IGNORE INTO places (name, district_name, state_name, type, pincode, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    for (const off of offices) {
      const officeName = off.Name || off.office_name || 'Sub Post Office';
      const district = off.District || off.district || '';
      const state = off.State || off.state || '';
      const taluk = off.Taluk || off.Block || off.taluk || '';
      const division = off.Division || off.division || '';
      const deliveryStatus = off.DeliveryStatus || off.delivery_status || 'Delivery';
      const lat = off.lat || null;
      const lng = off.lng || null;

      insert.run(
        pincode,
        officeName,
        district,
        state,
        taluk,
        division,
        deliveryStatus,
        lat,
        lng,
        JSON.stringify(off)
      );

      // Auto-populate into places table so it's instantly searchable
      insertPlace.run(
        officeName,
        district,
        state,
        'locality',
        pincode,
        lat,
        lng
      );
    }
  }

  insertPlace(place) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO places (name, district_name, state_name, type, pincode, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      place.name,
      place.district_name,
      place.state_name,
      place.type || 'locality',
      place.pincode || null,
      place.lat || null,
      place.lng || null
    );
    return { success: true };
  }

  bulkInsertPlaces(places) {
    if (!Array.isArray(places)) return { inserted: 0 };
    let count = 0;
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO places (name, district_name, state_name, type, pincode, lat, lng)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const p of places) {
      if (p.name && p.district_name && p.state_name) {
        stmt.run(
          p.name,
          p.district_name,
          p.state_name,
          p.type || 'locality',
          p.pincode || null,
          p.lat || null,
          p.lng || null
        );
        count++;
      }
    }
    return { inserted: count };
  }

  getStats() {
    const states = this.db.prepare('SELECT count(*) as count FROM states').get().count;
    const districts = this.db.prepare('SELECT count(*) as count FROM districts').get().count;
    const places = this.db.prepare('SELECT count(*) as count FROM places').get().count;
    const cachedPincodes = this.db.prepare('SELECT count(DISTINCT pincode) as count FROM pincodes_cache').get().count;

    return {
      total_states_and_uts: states,
      total_districts: districts,
      total_places: places,
      cached_pincodes: cachedPincodes
    };
  }
}

export const locationDb = new LocationDatabase();
