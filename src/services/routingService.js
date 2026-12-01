import { ApiClient } from './apiClient.js';

/**
 * Road-Network Shortest-Path Routing Service (Phase 5 Specification)
 * Communicates with backend proxy backed by OSRM Contraction Hierarchies and Google Routes.
 * Guarantees real road-following geometry (never straight-line or fake curves).
 */
export class RoutingService {
  /**
   * Computes the driving route between origin and destination
   * @param {{ lat: number, lng: number }} origin
   * @param {{ lat: number, lng: number }} destination
   * @returns {Promise<{
   *   coordinates: Array<[number, number]>,
   *   distanceKm: number,
   *   distanceMeters: number,
   *   durationSeconds: number,
   *   durationMins: number,
   *   steps: Array<{ instruction: string, streetName: string, distanceMeters: number, durationSeconds: number }>,
   *   engine: string
   * }>}
   */
  static async computeDrivingRoute(origin, destination) {
    if (!origin?.lat || !origin?.lng || !destination?.lat || !destination?.lng) {
      throw new Error('Both origin and destination coordinates are required to compute route');
    }

    const startLng = origin.lng;
    const startLat = origin.lat;
    const endLng = destination.lng;
    const endLat = destination.lat;

    const res = await ApiClient.get(
      `/api/proxy/route?startLng=${startLng}&startLat=${startLat}&endLng=${endLng}&endLat=${endLat}`
    );

    if (!res.success || !res.data) {
      throw new Error(res.error || 'Failed to compute road-network driving route');
    }

    const data = res.data;
    return {
      coordinates: data.coordinates || [],
      distanceKm: data.distanceKm || 0,
      distanceMeters: data.distanceMeters || 0,
      durationSeconds: data.durationSeconds || 0,
      durationMins: data.durationMins || 1,
      steps: data.steps || [],
      engine: data.engine || 'osrm_contraction_hierarchies',
    };
  }
}

