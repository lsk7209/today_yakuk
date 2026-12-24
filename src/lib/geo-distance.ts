function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

export function distanceKm(
  lat1: number | null | undefined,
  lon1: number | null | undefined,
  lat2: number | null | undefined,
  lon2: number | null | undefined,
): number {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return 0;
  const earthRadiusKm = 6371;
  const latitudeDelta = toRadians(lat2 - lat1);
  const longitudeDelta = toRadians(lon2 - lon1);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function longitudeDegreeScale(latitude: number) {
  return Math.cos((latitude * Math.PI) / 180);
}

/**
 * Human-readable straight-line distance. Below 1km a "0.0km" label hides
 * real differences (and reads like a data error), so short distances are
 * shown in metres rounded to 10m, and anything under 50m as "50m 이내".
 */
export function formatDistanceKm(km: number | null | undefined): string {
  if (km == null || !Number.isFinite(km) || km < 0) return "";
  if (km < 0.05) return "50m 이내";
  const metres = Math.round((km * 1000) / 10) * 10;
  if (metres < 1000) return `${metres}m`;
  return `${km.toFixed(1)}km`;
}
