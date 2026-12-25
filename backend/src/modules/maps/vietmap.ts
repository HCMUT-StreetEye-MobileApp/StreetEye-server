import { z } from 'zod';

// VietMap Maps API v4 (https://maps.vietmap.vn/docs/map-api/overview/).
// The "default" service key stays on this server; the app never sees it.
// Request coordinates are `lat,lng`; GeoJSON responses are `[lng, lat]`.

export interface LatLng { latitude: number; longitude: number }
export type Vehicle = 'motorcycle' | 'car';

export interface Suggestion { ref_id: string; name: string; address: string; display: string }
export interface Place { name: string; address: string; display: string; latitude: number; longitude: number }
export interface RouteInstruction {
  distance: number; time: number | null; sign: number | null; interval: [number, number];
  text: string; street_name: string; heading: number | null;
}
export interface RoutePath {
  distance: number; time: number; bbox: number[] | null;
  coordinates: [number, number][]; instructions: RouteInstruction[];
}

/** Everything the routes need from a map provider, so tests can swap in a fake. */
export interface MapProvider {
  autocomplete(text: string, focus: LatLng): Promise<Suggestion[]>;
  place(refId: string): Promise<Place | null>;
  route(origin: LatLng, destination: LatLng, vehicle: Vehicle): Promise<RoutePath | null>;
}

/**
 * auth: the key is wrong or the API is not enabled for it.
 * quota: a VietMap daily or per-minute limit was hit.
 * invalid: VietMap rejected the request itself.
 * unavailable: timeout, network failure, 5xx or an unreadable response.
 */
export class MapProviderError extends Error {
  constructor(readonly kind: 'auth' | 'quota' | 'invalid' | 'unavailable', readonly status?: number) {
    super('VietMap ' + kind + (status ? ' (HTTP ' + status + ')' : ''));
  }
}

const text = z.string().max(1000).nullish().transform((value) => value?.trim() ?? '');
const suggestionSchema = z.object({ ref_id: z.string().trim().min(1).max(500), name: text, address: text, display: text });
const placeSchema = z.object({
  name: text, address: text, display: text,
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
});
const instructionSchema = z.object({
  distance: z.number().min(0), time: z.number().min(0).nullish(), sign: z.number().int().nullish(),
  interval: z.tuple([z.number().int().min(0), z.number().int().min(0)]),
  text, street_name: text, heading: z.number().nullish(),
});
const pathSchema = z.object({
  distance: z.number().min(0), time: z.number().min(0), bbox: z.array(z.number()).length(4).nullish(),
  points: z.object({ coordinates: z.array(z.array(z.number()).min(2)).min(2) }),
  instructions: z.array(instructionSchema).nullish(),
});
const routeSchema = z.object({ code: z.string(), messages: z.unknown().optional(), paths: z.array(z.unknown()).nullish() });

const lonLat = ([lon, lat]: number[]): [number, number] => {
  if (!(Math.abs(lon!) <= 180 && Math.abs(lat!) <= 90)) throw new MapProviderError('unavailable');
  return [lon!, lat!];
};

function meters(a: [number, number], b: [number, number]) {
  const radians = Math.PI / 180;
  const h = Math.sin((b[1] - a[1]) * radians / 2) ** 2
    + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin((b[0] - a[0]) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

/**
 * Route v4 instruction intervals do not always index the returned points: on 2026-12-23 a 46-point
 * motorcycle route came back with intervals ending at 27, encoded or not, which put every turn hundreds
 * of metres early. Instruction distances still add up to the path, so when the intervals do not end on
 * the last point, each maneuver moves to the point nearest its distance along the geometry.
 */
export function alignIntervals(coordinates: [number, number][], steps: { distance: number; interval: [number, number] }[]): [number, number][] {
  const last = coordinates.length - 1;
  if (!steps.length || steps.at(-1)!.interval[1] === last) return steps.map((step) => step.interval);
  const along = [0];
  for (let i = 1; i <= last; i++) along.push(along[i - 1]! + meters(coordinates[i - 1]!, coordinates[i]!));
  const total = steps.reduce((sum, step) => sum + step.distance, 0);
  const scale = total > 0 ? along[last]! / total : 0;
  let index = 0, walked = 0;
  const starts = steps.map((step) => {
    const target = walked * scale;
    walked += step.distance;
    while (index < last && Math.abs(along[index + 1]! - target) <= Math.abs(along[index]! - target)) index++;
    return index;
  });
  return starts.map((start, k) => [start, k + 1 < starts.length ? starts[k + 1]! : last]);
}

export class VietMap implements MapProvider {
  constructor(private readonly key: string, private readonly timeoutMs = 5000,
    private readonly request: typeof fetch = fetch, private readonly base = 'https://maps.vietmap.vn/api/',
    private readonly reserve?: (operation: string) => Promise<boolean>) {}

  /** Calls one API. Retries once after a network error or 5xx; 401/423/429 are final. */
  private async read(path: string, params: [string, string][]): Promise<unknown> {
    const url = new URL(path, this.base);
    url.search = new URLSearchParams([['apikey', this.key], ...params]).toString();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.reserve) {
        let allowed: boolean;
        try { allowed = await this.reserve(path.split('/')[0]!); }
        catch { throw new MapProviderError('unavailable'); }
        if (!allowed) throw new MapProviderError('quota');
      }
      let response: Response;
      try {
        response = await this.request(url, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) });
      } catch {
        if (attempt === 1) throw new MapProviderError('unavailable');
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }
      if (response.status === 401 || response.status === 403) { await response.body?.cancel(); throw new MapProviderError('auth', response.status); }
      if (response.status === 423 || response.status === 429) { await response.body?.cancel(); throw new MapProviderError('quota', response.status); }
      if (response.status >= 500) {
        await response.body?.cancel();
        if (attempt === 1) throw new MapProviderError('unavailable', response.status);
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }
      // Route errors arrive as JSON with a `code`, so 4xx bodies are still read.
      try { return await response.json() as unknown; } catch { throw new MapProviderError('unavailable', response.status); }
    }
    throw new MapProviderError('unavailable');
  }

  async autocomplete(query: string, focus: LatLng): Promise<Suggestion[]> {
    const body = await this.read('autocomplete/v4', [
      ['text', query], ['focus', `${focus.latitude},${focus.longitude}`], ['display_type', '1'],
    ]);
    if (!Array.isArray(body)) throw new MapProviderError('unavailable');
    return body.flatMap((row) => {
      const item = suggestionSchema.safeParse(row);
      if (!item.success) return [];
      const { ref_id, name, address, display } = item.data;
      return [{ ref_id, name: name || display || address, address: address || display, display: display || [name, address].filter(Boolean).join(', ') }];
    }).slice(0, 10);
  }

  async place(refId: string): Promise<Place | null> {
    const body = await this.read('place/v4', [['refid', refId]]);
    const place = placeSchema.safeParse(body);
    if (!place.success) return null;
    const { name, address, display, lat, lng } = place.data;
    return { name: name || display || address, address: address || display, display: display || [name, address].filter(Boolean).join(', '), latitude: lat, longitude: lng };
  }

  async route(origin: LatLng, destination: LatLng, vehicle: Vehicle): Promise<RoutePath | null> {
    const body = routeSchema.safeParse(await this.read('route/v4', [
      ['point', `${origin.latitude},${origin.longitude}`], ['point', `${destination.latitude},${destination.longitude}`],
      ['vehicle', vehicle], ['points_encoded', 'false'],
    ]));
    if (!body.success) throw new MapProviderError('unavailable');
    switch (body.data.code) {
      case 'OK': break;
      case 'ZERO_RESULTS': return null;
      case 'OVER_DAILY_LIMIT': throw new MapProviderError('quota');
      case 'INVALID_REQUEST': case 'MAX_POINTS_EXCEED': throw new MapProviderError('invalid');
      default: throw new MapProviderError('unavailable');
    }
    const first = body.data.paths?.[0];
    if (first === undefined) return null;
    const path = pathSchema.safeParse(first);
    if (!path.success) throw new MapProviderError('unavailable');
    const coordinates = path.data.points.coordinates.map(lonLat);
    const steps = path.data.instructions ?? [];
    const intervals = alignIntervals(coordinates, steps);
    const last = coordinates.length - 1;
    const instructions = steps.map((step, k) => ({
      distance: step.distance, time: step.time ?? null, sign: step.sign ?? null,
      interval: [Math.min(intervals[k]![0], last), Math.min(intervals[k]![1], last)] as [number, number],
      text: step.text, street_name: step.street_name, heading: step.heading == null ? null : ((step.heading % 360) + 360) % 360,
    }));
    return { distance: path.data.distance, time: path.data.time, bbox: path.data.bbox ?? null, coordinates, instructions };
  }
}
