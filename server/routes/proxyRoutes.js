import express from 'express';
import { ProxyService } from '../services/proxyService.js';
import { authenticateUser } from '../middleware/authenticate.js';
import { apiRateLimiter } from '../middleware/rateLimiter.js';

export const proxyRouter = express.Router();

proxyRouter.use(authenticateUser);
proxyRouter.use(apiRateLimiter);

// Google Places API (New) Autocomplete Proxy
proxyRouter.get('/places/autocomplete', async (req, res) => {
  try {
    const { q, biasLat, biasLng, limit } = req.query;
    if (!q || q.trim().length === 0) {
      return res.json({ success: true, count: 0, data: [] });
    }

    const results = await ProxyService.autocompletePlaces(q, {
      biasLat: biasLat ? parseFloat(biasLat) : null,
      biasLng: biasLng ? parseFloat(biasLng) : null,
      limit: limit ? parseInt(limit, 10) : 10,
    });

    res.json({
      success: true,
      query: q,
      count: results.length,
      data: results,
    });
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// Google Places API (New) Place Details Proxy
proxyRouter.get('/places/details', async (req, res) => {
  try {
    const { placeId } = req.query;
    if (!placeId) {
      return res.status(400).json({ success: false, error: 'Missing required placeId query parameter' });
    }

    const details = await ProxyService.getPlaceDetails(placeId);
    if (!details) {
      return res.status(404).json({ success: false, error: 'Place details not found or provider unavailable' });
    }

    res.json({ success: true, data: details });
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// Geocoding Search Proxy (Multi-Entity, Rooftop-Precision & Proximity Biasing)
proxyRouter.get('/search', async (req, res) => {
  try {
    const { q, state, district, limit, biasLat, biasLng } = req.query;
    if (!q || q.trim().length === 0) {
      return res.json({ success: true, count: 0, data: [] });
    }

    const results = await ProxyService.searchLocations(
      q,
      state || '',
      district || '',
      limit ? parseInt(limit, 10) : 10,
      biasLat,
      biasLng
    );

    res.json({
      success: true,
      query: q,
      count: results.length,
      data: results,
    });
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// Reverse Geocoding Proxy
proxyRouter.get('/reverse', async (req, res) => {
  try {
    const { lat, lng } = req.query;
    const result = await ProxyService.reverseGeocode(lat, lng);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Route Calculation Proxy
proxyRouter.get('/route', async (req, res) => {
  try {
    const { startLng, startLat, endLng, endLat } = req.query;
    if (!startLng || !startLat || !endLng || !endLat) {
      return res.status(400).json({
        success: false,
        error: 'Missing required route coordinates: startLng, startLat, endLng, endLat',
      });
    }

    const route = await ProxyService.getDrivingRoute(startLng, startLat, endLng, endLat);
    res.json({ success: true, data: route });
  } catch (err) {
    res.status(502).json({ success: false, error: err.message });
  }
});

// PIN Code Lookup Proxy
proxyRouter.get('/pincode/:pincode', async (req, res) => {
  try {
    const { pincode } = req.params;
    const result = await ProxyService.lookupPincode(pincode);
    if (!result.found) {
      return res.status(404).json({
        success: false,
        pincode,
        error: `No post offices found for PIN code ${pincode}`,
      });
    }
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});
