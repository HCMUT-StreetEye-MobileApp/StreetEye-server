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

export class VietMap implements MapProvider {
  constructor(private readonly key: string, private readonly timeoutMs = 5000,
    private readonly request: typeof fetch = fetch, private readonly base = 'https://maps.vietmap.vn/api/') {}

  /** Calls one API. Retries once after a network error or 5xx; 401/423/429 are final. */
  private async read(path: string, params: [string, string][]): Promise<unknown> {
    const url = new URL(path, this.base);
    url.search = new URLSearchParams([['apikey', this.key], ...params]).toString();
    for (let attempt = 0; attempt < 2; attempt++) {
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
    const last = coordinates.length - 1;
    const instructions = (path.data.instructions ?? []).map((step) => ({
      distance: step.distance, time: step.time ?? null, sign: step.sign ?? null,
      interval: [Math.min(step.interval[0], last), Math.min(step.interval[1], last)] as [number, number],
      text: step.text, street_name: step.street_name, heading: step.heading == null ? null : ((step.heading % 360) + 360) % 360,
    }));
    return { distance: path.data.distance, time: path.data.time, bbox: path.data.bbox ?? null, coordinates, instructions };
  }
}
