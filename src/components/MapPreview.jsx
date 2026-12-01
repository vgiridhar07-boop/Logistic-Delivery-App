import { useEffect, useState, useRef } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Popup,
  Polyline,
  useMap,
  useMapEvents,
  CircleMarker,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { formatLocationAddress } from '../services/locationSearchService.js';

// Fix default Leaflet icon paths in Vite
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

function createColoredIcon(color, label = '') {
  const svgTemplate = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="30" height="44">
      <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24C24 5.4 18.6 0 12 0z" fill="${color}" stroke="#fff" stroke-width="2"/>
      <circle cx="12" cy="12" r="5" fill="#fff"/>
      ${label ? `<text x="12" y="15" font-size="8" font-weight="bold" fill="${color}" text-anchor="middle">${label}</text>` : ''}
    </svg>
  `;
  return L.divIcon({
    html: svgTemplate,
    className: 'custom-marker-icon',
    iconSize: [30, 44],
    iconAnchor: [15, 44],
    popupAnchor: [0, -44],
  });
}

const pickupIcon = createColoredIcon('#16a34a', 'P'); // green
const dropIcon = createColoredIcon('#dc2626', 'D');   // red

// Auto-fit bounds when markers or route change
function FitBounds({ pickup, drop, driverLocation, routeCoords }) {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    if (!container) return;
    if (container.isConnected) map.invalidateSize();
    const observer = new ResizeObserver(() => {
      if (container.isConnected) map.invalidateSize();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  useEffect(() => {
    const validRouteCoords = (routeCoords || []).filter(
      (pt) => Array.isArray(pt) && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1]))
    );
    if (validRouteCoords.length > 1) {
      const bounds = L.latLngBounds(validRouteCoords);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [50, 50], maxZoom: 16 });
      }
      return;
    }

    const points = [];
    if (Number.isFinite(Number(pickup?.lat)) && Number.isFinite(Number(pickup?.lng))) {
      points.push([Number(pickup.lat), Number(pickup.lng)]);
    }
    if (Number.isFinite(Number(drop?.lat)) && Number.isFinite(Number(drop?.lng))) {
      points.push([Number(drop.lat), Number(drop.lng)]);
    }
    if (Number.isFinite(Number(driverLocation?.lat)) && Number.isFinite(Number(driverLocation?.lng))) {
      points.push([Number(driverLocation.lat), Number(driverLocation.lng)]);
    }

    if (points.length > 1) {
      const bounds = L.latLngBounds(points);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [50, 50], maxZoom: 15 });
      }
    } else if (points.length === 1) {
      map.setView(points[0], 14);
    }
  }, [
    map,
    pickup?.lat,
    pickup?.lng,
    drop?.lat,
    drop?.lng,
    driverLocation?.lat,
    driverLocation?.lng,
    routeCoords,
  ]);

  return null;
}

// Map Click Listener component
function MapClickHandler({ onClick, enabled }) {
  useMapEvents({
    click(e) {
      if (enabled && onClick) {
        onClick({ lat: e.latlng.lat, lng: e.latlng.lng });
      }
    },
  });
  return null;
}

// Pulsing driver marker
function DriverMarker({ position }) {
  return (
    <>
      <CircleMarker
        center={position}
        radius={18}
        pathOptions={{
          color: '#3b82f6',
          fillColor: '#3b82f6',
          fillOpacity: 0.2,
          weight: 1,
        }}
      />
      <CircleMarker
        center={position}
        radius={7}
        pathOptions={{
          color: '#ffffff',
          fillColor: '#2563eb',
          fillOpacity: 1,
          weight: 2,
        }}
      >
        <Popup>Driver Partner Live Location</Popup>
      </CircleMarker>
    </>
  );
}

export default function MapPreview({
  center = [20.5937, 78.9629],
  zoom = 5,
  pickup,
  drop,
  showRoute = false,
  routeCoords: propRouteCoords,
  onRouteCalculated,
  driverLocation,
  height = '300px',
  interactiveSelection = false,
  activeMode = 'pickup', // 'pickup' | 'drop'
  onPinChange,
  onMapClick,
}) {
  const [routeCoords, setRouteCoords] = useState(propRouteCoords || []);
  const [routeError, setRouteError] = useState(false);
  const [isRouting, setIsRouting] = useState(false);
  const abortRef = useRef(null);

  const normPickup = pickup
    ? {
        ...pickup,
        address: formatLocationAddress(pickup.address ?? pickup.formattedAddress, pickup.display_name || pickup.name),
        lng: pickup.lng ?? pickup.lon,
      }
    : null;
  const normDrop = drop
    ? {
        ...drop,
        address: formatLocationAddress(drop.address ?? drop.formattedAddress, drop.display_name || drop.name),
        lng: drop.lng ?? drop.lon,
      }
    : null;
  const normDriver = driverLocation
    ? { ...driverLocation, lng: driverLocation.lng ?? driverLocation.lon }
    : null;
  const normCenter = Array.isArray(center) && Number.isFinite(Number(center[0])) && Number.isFinite(Number(center[1]))
    ? [Number(center[0]), Number(center[1])]
    : Number.isFinite(Number(center?.lat)) && Number.isFinite(Number(center?.lng ?? center?.lon))
      ? [Number(center.lat), Number(center.lng ?? center.lon)]
      : [20.5937, 78.9629];

  const hasPickup = Number.isFinite(Number(normPickup?.lat)) && Number.isFinite(Number(normPickup?.lng));
  const hasDrop = Number.isFinite(Number(normDrop?.lat)) && Number.isFinite(Number(normDrop?.lng));
  const hasDriver = Number.isFinite(Number(normDriver?.lat)) && Number.isFinite(Number(normDriver?.lng));

  // Sync external routeCoords if passed
  useEffect(() => {
    if (propRouteCoords && propRouteCoords.length > 0) {
      setRouteCoords(propRouteCoords);
      setRouteError(false);
    }
  }, [propRouteCoords]);

  // Fetch road route via secure backend proxy if not provided by parent
  useEffect(() => {
    if (!showRoute || !hasPickup || !hasDrop) {
      if (!propRouteCoords) setRouteCoords([]);
      setRouteError(false);
      return;
    }

    if (propRouteCoords && propRouteCoords.length > 0) {
      return; // Already provided by parent
    }

    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsRouting(true);

    const url = `/api/proxy/route?startLng=${normPickup.lng}&startLat=${normPickup.lat}&endLng=${normDrop.lng}&endLat=${normDrop.lat}`;

    fetch(url, { signal: controller.signal, credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error(`Route fetch error: HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (data.success && data.data) {
          const r = data.data;
          const coords = r.coordinates || (r.geometry?.coordinates ? r.geometry.coordinates.map(([lng, lat]) => [lat, lng]) : []);
          setRouteCoords(coords);
          setRouteError(false);
          if (onRouteCalculated) {
            onRouteCalculated({
              distanceKm: r.distanceKm,
              distanceMeters: r.distanceMeters,
              durationSeconds: r.durationSeconds,
              durationMins: r.durationMins,
              coordinates: coords,
              steps: r.steps || [],
              engine: r.engine,
            });
          }
        } else {
          setRouteCoords([]);
          setRouteError(true);
        }
      })
      .catch((err) => {
        if (err.name !== 'AbortError') {
          console.warn('[MapPreview Route Error]', err.message);
          setRouteCoords([]);
          setRouteError(true);
        }
      })
      .finally(() => {
        setIsRouting(false);
      });

    return () => controller.abort();
  }, [
    showRoute,
    hasPickup,
    hasDrop,
    normPickup?.lat,
    normPickup?.lng,
    normDrop?.lat,
    normDrop?.lng,
    propRouteCoords,
  ]);

  return (
    <div
      className="relative w-full h-full min-h-[240px] overflow-hidden rounded-xl border border-gray-200 shadow-sm"
      style={{ height }}
    >
      <style>{`
        .custom-marker-icon {
          background: none !important;
          border: none !important;
        }
      `}</style>

      {interactiveSelection && (
        <div className="absolute top-2 left-2 z-[1000] rounded-lg bg-white/95 backdrop-blur px-3 py-1.5 text-xs font-medium text-slate-700 shadow-md border border-slate-200 flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-full ${activeMode === 'pickup' ? 'bg-emerald-500' : 'bg-red-500'}`} />
          <span>Click map or drag pin to adjust <strong>{activeMode === 'pickup' ? 'Pickup' : 'Drop'}</strong></span>
        </div>
      )}

      <MapContainer
        center={normCenter}
        zoom={zoom}
        className="h-full w-full min-h-[240px]"
        scrollWheelZoom={true}
        zoomControl={true}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        <FitBounds pickup={normPickup} drop={normDrop} driverLocation={normDriver} routeCoords={routeCoords} />

        {/* Map Click Listener */}
        <MapClickHandler
          enabled={interactiveSelection}
          onClick={(coords) => {
            if (onMapClick) onMapClick(coords);
          }}
        />

        {/* Pickup marker */}
        {hasPickup && (
          <Marker
            position={[normPickup.lat, normPickup.lng]}
            icon={pickupIcon}
            draggable={interactiveSelection && activeMode === 'pickup'}
            eventHandlers={{
              dragend: (e) => {
                const latlng = e.target.getLatLng();
                if (onPinChange) onPinChange({ lat: latlng.lat, lng: latlng.lng, mode: 'pickup' });
              },
            }}
          >
            <Popup>
              <div className="text-xs">
                <strong className="text-emerald-700 block">Pickup Location</strong>
                <p className="mt-0.5 text-gray-600">{normPickup.address || 'Pickup Point'}</p>
                <p className="mt-1 font-mono text-[10px] text-gray-400">
                  {normPickup.lat.toFixed(5)}, {normPickup.lng.toFixed(5)}
                </p>
                {interactiveSelection && activeMode === 'pickup' && (
                  <span className="mt-1 block text-[10px] font-semibold text-emerald-600">
                    Drag pin to adjust exact location
                  </span>
                )}
              </div>
            </Popup>
          </Marker>
        )}

        {/* Drop marker */}
        {hasDrop && (
          <Marker
            position={[normDrop.lat, normDrop.lng]}
            icon={dropIcon}
            draggable={interactiveSelection && activeMode === 'drop'}
            eventHandlers={{
              dragend: (e) => {
                const latlng = e.target.getLatLng();
                if (onPinChange) onPinChange({ lat: latlng.lat, lng: latlng.lng, mode: 'drop' });
              },
            }}
          >
            <Popup>
              <div className="text-xs">
                <strong className="text-red-700 block">Drop Location</strong>
                <p className="mt-0.5 text-gray-600">{normDrop.address || 'Drop Point'}</p>
                <p className="mt-1 font-mono text-[10px] text-gray-400">
                  {normDrop.lat.toFixed(5)}, {normDrop.lng.toFixed(5)}
                </p>
                {interactiveSelection && activeMode === 'drop' && (
                  <span className="mt-1 block text-[10px] font-semibold text-red-600">
                    Drag pin to adjust exact destination
                  </span>
                )}
              </div>
            </Popup>
          </Marker>
        )}

        {/* Google-Maps Style Road-Network Dual-Stroke Polyline (Phase 5) */}
        {routeCoords.length > 0 && (
          <>
            {/* Outer casing */}
            <Polyline
              positions={routeCoords}
              pathOptions={{
                color: '#185ABC',
                weight: 8,
                opacity: 0.95,
                lineJoin: 'round',
                lineCap: 'round',
              }}
            />
            {/* Inner fill */}
            <Polyline
              positions={routeCoords}
              pathOptions={{
                color: '#4285F4',
                weight: 5,
                opacity: 1.0,
                lineJoin: 'round',
                lineCap: 'round',
              }}
            />
          </>
        )}

        {/* Driver live position */}
        {hasDriver && (
          <DriverMarker position={[normDriver.lat, normDriver.lng]} />
        )}
      </MapContainer>

      {/* Road route calculation status indicator */}
      {routeError && showRoute && hasPickup && hasDrop && (
        <div className="absolute bottom-2 left-2 z-[1000] rounded-xl bg-amber-50 px-3 py-1.5 text-xs text-amber-800 shadow border border-amber-200">
          Turn-by-turn road route recalculating...
        </div>
      )}
    </div>
  );
}
