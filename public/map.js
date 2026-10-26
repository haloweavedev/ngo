// public/map.js

(async function initMap() {
  // Center roughly on Bengaluru
  const initialCenter = [12.9716, 77.5946];
  const initialZoom = 11;

  const map = L.map('map').setView(initialCenter, initialZoom);

  // --- Base map layer ---
  // Simple and sure-fire: use OpenStreetMap raster tiles.
  // Later you can replace this with MapTiler tiles
  // that use your Bengaluru .mbtiles dataset.
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);

  // --- Load NGO GeoJSON points ---
  let geojson;
  try {
    const res = await fetch('/data/ngo-points.geojson');
    if (!res.ok) {
      console.error('Failed to load /data/ngo-points.geojson', res.status);
      return;
    }
    geojson = await res.json();
  } catch (err) {
    console.error('Error fetching ngo-points.geojson:', err);
    return;
  }

  if (!geojson || !Array.isArray(geojson.features)) {
    console.error('Invalid GeoJSON data');
    return;
  }

  // Convert GeoJSON features into Leaflet heatmap points:
  // [lat, lon, intensity]
  const heatPoints = geojson.features
    .map((f) => {
      if (
        !f.geometry ||
        f.geometry.type !== 'Point' ||
        !Array.isArray(f.geometry.coordinates)
      ) {
        return null;
      }
      const [lon, lat] = f.geometry.coordinates;
      if (typeof lat !== 'number' || typeof lon !== 'number') {
        return null;
      }
      return [lat, lon, 0.7]; // 0.7 is the "intensity" weight
    })
    .filter(Boolean);

  if (heatPoints.length === 0) {
    console.warn('No valid points found in ngo-points.geojson');
    return;
  }

  // --- Create heat layer ---
  const heatLayer = L.heatLayer(heatPoints, {
    radius: 25,
    blur: 15,
    maxZoom: 17,
  });

  heatLayer.addTo(map);

  console.log(`Added ${heatPoints.length} points to heatmap`);
})();
