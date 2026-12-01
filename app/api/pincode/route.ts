import { NextResponse } from 'next/server';
import { getPinCentroid, isValidIndianPin } from '@/lib/geo';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const pin = searchParams.get('pin')?.trim() || '';
  const latParam = searchParams.get('lat');
  const lngParam = searchParams.get('lng');

  // Reverse geocode coordinates when browser live GPS location is granted
  if (latParam && lngParam) {
    const lat = Number(latParam);
    const lng = Number(lngParam);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return NextResponse.json({ error: 'Invalid GPS coordinates.' }, { status: 400 });
    }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
        {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'DealerConnectAI/1.0' },
          cache: 'no-store',
        }
      );
      clearTimeout(t);
      if (res.ok) {
        const geo = await res.json();
        const addr = geo?.address || {};
        const area =
          addr.suburb ||
          addr.neighbourhood ||
          addr.village ||
          addr.town ||
          addr.city ||
          addr.state_district ||
          null;
        const city = addr.city || addr.town || addr.village || addr.state_district || area || null;
        const state = addr.state || null;
        const resolvedPin =
          typeof addr.postcode === 'string' && isValidIndianPin(addr.postcode.trim())
            ? addr.postcode.trim()
            : null;
        const label =
          [area && area !== city ? area : null, city, state]
            .filter(Boolean)
            .slice(0, 2)
            .join(', ') || `GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
        return NextResponse.json({
          found: true,
          pinCode: resolvedPin,
          city: city || label,
          state,
          label,
          lat,
          lng,
          source: 'nominatim',
        });
      }
    } catch {
      // Offline / network restricted fallback: keep genuine GPS coords without faking a city
    }
    return NextResponse.json({
      found: true,
      pinCode: null,
      city: 'Live GPS Location',
      state: null,
      label: `Current GPS (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
      lat,
      lng,
      source: 'gps_coords',
    });
  }

  // Indian 6-digit PIN lookup via India Post API -> verified centroid directory fallback
  if (!isValidIndianPin(pin)) {
    return NextResponse.json(
      { found: false, error: 'Please enter a valid 6-digit Indian PIN code (e.g. starting with 1-9).' },
      { status: 400 }
    );
  }

  const centroid = getPinCentroid(pin);

  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4500);
    const res = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(pin)}`, {
      signal: ctrl.signal,
      cache: 'no-store',
    });
    clearTimeout(t);

    if (res.ok) {
      const json = await res.json();
      const first = Array.isArray(json) ? json[0] : null;
      const postOffice =
        first?.Status === 'Success' && Array.isArray(first?.PostOffice) && first.PostOffice.length > 0
          ? first.PostOffice[0]
          : null;

      if (postOffice) {
        const areaName = String(postOffice.Name || '').trim();
        const district = String(postOffice.District || postOffice.Block || '').trim();
        const state = String(postOffice.State || '').trim();
        const city = district || areaName;
        const label = areaName && district && areaName !== district
          ? `${areaName}, ${district} (${pin})`
          : `${city}${state ? `, ${state}` : ''} (${pin})`;
        return NextResponse.json({
          found: true,
          pinCode: pin,
          area: areaName || city,
          city,
          district,
          state,
          label,
          lat: centroid?.lat ?? null,
          lng: centroid?.lng ?? null,
          source: 'india_post',
        });
      }
      if (first?.Status === 'Error' && !centroid) {
        return NextResponse.json(
          { found: false, error: `PIN code ${pin} was not found. Please check and try again.` },
          { status: 404 }
        );
      }
    }
  } catch {
    // External postal lookup unreachable (offline/sandbox): check verified Indian PIN directory
  }

  if (centroid) {
    return NextResponse.json({
      found: true,
      pinCode: pin,
      area: centroid.city,
      city: centroid.city,
      district: centroid.city,
      state: null,
      label: centroid.label,
      lat: centroid.lat,
      lng: centroid.lng,
      source: 'verified_directory',
    });
  }

  return NextResponse.json(
    {
      found: false,
      error: `PIN code ${pin} could not be resolved right now. Please verify the 6 digits or use Live Location.`,
    },
    { status: 404 }
  );
}
