// scripts/geocode-ngos.js
// Node 18+ required (for global fetch)

const fs = require('fs');
const path = require('path');

const INPUT_PATH = path.join(process.cwd(), 'outputs', 'table-results.json');
const OUTPUT_DIR = path.join(process.cwd(), 'public', 'data');
const OUTPUT_PATH = path.join(OUTPUT_DIR, 'ngo-points.geojson');

/**
 * Simple sleep helper to respect rate limits.
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Geocode a single address using Nominatim (OpenStreetMap).
 * IMPORTANT: Replace the email in the User-Agent with your own.
 */
async function geocodeAddress(address) {
  const url =
    `https://nominatim.openstreetmap.org/search?` +
    `format=json&q=${encodeURIComponent(address)}` +
    `&limit=1&addressdetails=0`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'bengaluru-ngo-heatmap/1.0 (YOUR_EMAIL_HERE)',
    },
  });

  if (!res.ok) {
    console.error(`Geocode error ${res.status} for address: ${address}`);
    return null;
  }

  const data = await res.json();
  if (!data[0]) {
    console.warn(`No geocode result for address: ${address}`);
    return null;
  }

  return {
    lat: parseFloat(data[0].lat),
    lon: parseFloat(data[0].lon),
  };
}

async function main() {
  console.log('Reading table data from:', INPUT_PATH);
  const raw = JSON.parse(fs.readFileSync(INPUT_PATH, 'utf8'));
  const rows = raw?.table?.rows || [];

  console.log(`Found ${rows.length} rows in table-results.json`);

  // Cache to avoid geocoding the same address multiple times
  const addressCache = new Map();

  const features = [];

  for (const row of rows) {
    const srNo = row['Sr. No.'] || null;
    const name = row['Name of NPO'] || null;
    const address = row['Address'] || null;
    const sectors = row['Sectors working in'] || null;

    if (!address) continue;

    // Use cache to avoid calling Nominatim for identical addresses
    let coords = addressCache.get(address);
    if (coords === undefined) {
      console.log(`Geocoding: ${address}`);
      try {
        coords = await geocodeAddress(address);
      } catch (err) {
        console.error('Error geocoding address:', address, err);
        coords = null;
      }

      addressCache.set(address, coords);

      // Nominatim etiquette: do not hammer the service
      await sleep(1200);
    }

    if (!coords) {
      // Skip this row if we couldn't geocode it
      continue;
    }

    features.push({
      type: 'Feature',
      properties: {
        srNo,
        name,
        sectors,
        address,
      },
      geometry: {
        type: 'Point',
        coordinates: [coords.lon, coords.lat], // [lon, lat]
      },
    });
  }

  const geojson = {
    type: 'FeatureCollection',
    features,
  };

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(geojson, null, 2), 'utf8');
  console.log(`Wrote ${features.length} features to ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error('Geocoding failed:', err);
  process.exit(1);
});
