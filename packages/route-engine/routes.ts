/**
 * Route engine: flight / straight geodesic connections, multi-stop waypoint
 * routes, and road routing through a local GraphHopper server when installed.
 * Never invents a road route: if no offline router covers the region, it throws.
 */
import {
  geodesicPath, geodesicDistanceKm, cumulativeDistancesKm, unwrapLongitudes, assertLngLat, nearestLon, type LngLat,
} from '../geo-engine/geodesy.ts';
import type { DistanceClass, RoutePlan, RouteType } from '../animation-engine/types.ts';

export class RouteError extends Error {
  constructor(public code: 'ROUTING_UNAVAILABLE' | 'ROUTE_FAILED' | 'SAME_PLACE', message: string) {
    super(message);
  }
}

export function classifyDistance(km: number): DistanceClass {
  if (km < 120) return 'local';
  if (km < 1200) return 'regional';
  if (km < 4000) return 'international';
  if (km < 9000) return 'intercontinental';
  return 'very-long';
}

export interface RoadRouter {
  name: string;
  route(points: LngLat[], profile: 'car' | 'foot'): Promise<{ coordinates: LngLat[]; distanceKm: number; source: string }>;
}

let roadRouter: RoadRouter | undefined;
export function registerRoadRouter(r: RoadRouter | undefined): void {
  roadRouter = r;
}

export async function buildRoute(waypoints: LngLat[], type: RouteType): Promise<RoutePlan> {
  waypoints.forEach((p, i) => assertLngLat(p, `waypoint ${i}`));
  if (waypoints.length < 2) throw new RouteError('ROUTE_FAILED', 'A route needs at least two places.');
  for (let i = 1; i < waypoints.length; i++) {
    if (geodesicDistanceKm(waypoints[i - 1], waypoints[i]) < 0.5) {
      throw new RouteError('SAME_PLACE', 'Origin and destination are the same place (less than 500 m apart). Choose two different places.');
    }
  }

  let coords: LngLat[] = [];
  const legs: RoutePlan['legs'] = [];
  let source = 'WGS84 geodesic (GeographicLib)';
  let disclaimer = 'Illustrative great-circle (geodesic) connection between the two cities; not an actual airline flight track.';
  if (type === 'driving' || type === 'walking') {
    if (!roadRouter) {
      throw new RouteError('ROUTING_UNAVAILABLE', `Offline ${type} routing is not included in this version (it needs a road-network router and routing data). Use --route flight or --route straight.`);
    }
    const r = await roadRouter.route(waypoints, type === 'driving' ? 'car' : 'foot');
    coords = unwrapLongitudes(r.coordinates);
    source = r.source;
    disclaimer = `${type === 'driving' ? 'Driving' : 'Walking'} route computed offline by ${roadRouter.name} on OpenStreetMap road data.`;
    legs.push({ from: 0, to: waypoints.length - 1, startIndex: 0, endIndex: coords.length - 1, km: r.distanceKm });
  } else {
    for (let i = 1; i < waypoints.length; i++) {
      const leg = geodesicPath(waypoints[i - 1], waypoints[i], 8, 1500);
      const startIndex = Math.max(0, coords.length - 1);
      if (coords.length) {
        // continue longitude continuity across legs
        const ref = coords[coords.length - 1][0];
        const shifted = leg.map(([lon, lat]) => [lon + (nearestLon(leg[0][0], ref) - leg[0][0]), lat] as LngLat);
        coords.push(...shifted.slice(1));
      } else coords.push(...leg);
      legs.push({ from: i - 1, to: i, startIndex, endIndex: coords.length - 1, km: geodesicDistanceKm(waypoints[i - 1], waypoints[i]) });
    }
    if (type === 'straight') disclaimer = 'Shortest geographic (geodesic) line between the places.';
  }

  const cumulativeKm = cumulativeDistancesKm(coords);
  const totalKm = cumulativeKm[cumulativeKm.length - 1];
  const geodesicKm = legs.reduce((s, l) => s + l.km, 0);
  const lons = coords.map((c) => c[0]);
  const crossesAntimeridian = Math.max(...lons) > 180 || Math.min(...lons) < -180;
  return {
    type,
    coordinates: coords,
    cumulativeKm,
    totalKm,
    geodesicKm: type === 'driving' || type === 'walking' ? totalKm : geodesicKm,
    distanceClass: classifyDistance(geodesicDistanceKm(waypoints[0], waypoints[waypoints.length - 1])),
    crossesAntimeridian,
    legs,
    disclaimer,
    source,
  };
}

/** Validate route geometry invariants (used by tests and before rendering). */
export function validateRoute(r: RoutePlan, waypoints: LngLat[]): string[] {
  const errs: string[] = [];
  const first = r.coordinates[0];
  const last = r.coordinates[r.coordinates.length - 1];
  const end = waypoints[waypoints.length - 1];
  if (geodesicDistanceKm(first, waypoints[0]) > 0.5) errs.push('route does not start at the origin');
  if (geodesicDistanceKm([((last[0] + 540) % 360) - 180, last[1]], end) > 0.5 && r.type !== 'driving' && r.type !== 'walking') errs.push('route does not end at the destination');
  for (let i = 1; i < r.coordinates.length; i++) {
    if (Math.abs(r.coordinates[i][0] - r.coordinates[i - 1][0]) > 180) errs.push(`longitude discontinuity at index ${i}`);
    if (Math.abs(r.coordinates[i][1]) > 90) errs.push(`invalid latitude at index ${i}`);
  }
  if (r.type === 'flight' || r.type === 'straight') {
    const rel = Math.abs(r.totalKm - r.geodesicKm) / Math.max(1, r.geodesicKm);
    if (rel > 0.002) errs.push(`polyline length deviates from geodesic distance by ${(rel * 100).toFixed(2)}%`);
  }
  return errs;
}
