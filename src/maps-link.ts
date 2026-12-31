/** Directions link for a trailhead or journal pin, using the device maps app when possible. */
export function mapsDirectionsUrl(lat: number, lng: number): string {
  const dest = `${lat},${lng}`;
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return `https://maps.apple.com/?daddr=${encodeURIComponent(dest)}`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}
