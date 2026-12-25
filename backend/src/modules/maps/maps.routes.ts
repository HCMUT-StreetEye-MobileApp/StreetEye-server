import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import type { Pool } from 'pg';
import type { AppConfig } from '../../config/env.js';
import { limits } from '../../contracts/schemas.js';
import { createValidator } from '../../contracts/validation.js';
import { AppError } from '../../http/errors.js';
import type { Logger } from '../../shared/logger.js';
import { Quota, TtlCache } from './guard.js';
import { MapProviderError, VietMap, type LatLng, type MapProvider, type Place, type Suggestion, type Vehicle } from './vietmap.js';

export interface MapsDependencies {
  /** Undefined when VIETMAP_API_KEY is not set: every map endpoint then answers 503. */
  provider?: MapProvider | undefined;
  dailyLimit: number;
  perMinuteLimit: number;
  clientLimit?: number;
  now?: () => number;
}

export function mapsFromConfig(config: AppConfig, pool?: Pick<Pool,'query'>): MapsDependencies {
  const reserve = async (operation:string) => {
    if(!pool) throw new Error('Map budget unavailable');
    const result=await pool.query('SELECT streeteye_private.reserve_map_call($1,$2) ok',[operation,config.MAPS_DAILY_LIMIT]);
    return result.rows[0]?.ok === true;
  };
  return {
    provider: config.VIETMAP_API_KEY ? new VietMap(config.VIETMAP_API_KEY, config.MAPS_TIMEOUT_MS, fetch, undefined, reserve) : undefined,
    dailyLimit: config.MAPS_DAILY_LIMIT, perMinuteLimit: config.MAPS_PER_MINUTE_LIMIT,
    clientLimit: config.MAPS_CLIENT_PER_MINUTE_LIMIT,
  };
}

const queryValidator = createValidator(true), bodyValidator = createValidator();
// Ho Chi Minh City centre. Both demo regions are in the city, so searches without a focus favour them.
const DEFAULT_FOCUS: LatLng = { latitude: 10.78, longitude: 106.7 };
// A rough box around Vietnam, to refuse obvious mistakes before spending quota.
const inVietnam = (p: LatLng) => p.latitude >= 8 && p.latitude <= 24 && p.longitude >= 102 && p.longitude <= 110;

const invalid = (message: string, code = 'INVALID_REQUEST') => new AppError(422, code, message);
const limited = () => new AppError(429, 'RATE_LIMITED', 'Map lookups are paused to stay within the provider quota. Try again later.');
const unavailable = () => new AppError(503, 'MAPS_UNAVAILABLE', 'Map search and routing are temporarily unavailable.');
const tooLong = () => new AppError(413, 'ROUTE_TOO_LARGE', 'Choose a destination within 50 km.');

function meters(a: LatLng, b: LatLng) {
  const radians = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * radians / 2) ** 2
    + Math.cos(a.latitude * radians) * Math.cos(b.latitude * radians) * Math.sin((b.longitude - a.longitude) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

/**
 * Search, place lookup and motorcycle routing through VietMap, keeping the service key on the server.
 * No sign-in is needed: the app plans routes before the rider signs in. The quota guard and caches
 * protect the key instead, and nothing the rider typed or where they are is logged.
 */
export function mapRoutes(deps: MapsDependencies, log: Logger = () => {}) {
  const now = deps.now ?? Date.now;
  const quota = new Quota(deps.dailyLimit, deps.perMinuteLimit, now);
  const salt=randomUUID();
  const clients = new TtlCache<Quota>(24*60*60_000, 2048, now);
  const suggestions = new TtlCache<Suggestion[]>(10 * 60_000, 500, now);
  const places = new TtlCache<Place>(24 * 60 * 60_000, 1000, now);
  const router = Router();

  async function call<T>(req:Request, operation: string, work: (provider: MapProvider) => Promise<T>): Promise<T> {
    const provider = deps.provider;
    if (!provider) throw unavailable();
    const id=createHash('sha256').update(salt).update(req.ip ?? 'unknown').digest('hex');
    let client=clients.get(id);
    if(!client){
      client=new Quota(Math.max(1,Math.ceil(deps.dailyLimit/4)),deps.clientLimit ?? 15,now);
      clients.set(id,client);
    }
    if (!client.take(operation)) throw limited();
    if (!quota.take(operation)) throw limited();
    try {
      return await work(provider);
    } catch (error) {
      if (!(error instanceof MapProviderError)) throw error;
      log('maps.provider_error', { operation, kind: error.kind, status: error.status ?? null });
      if (error.kind === 'quota') throw limited();
      if (error.kind === 'invalid') throw invalid('The map provider rejected these points.', 'INVALID_COORDINATES');
      throw unavailable();
    }
  }

  router.get('/maps/autocomplete', async (req, res) => {
    const input: Record<string, unknown> = { ...req.query };
    if (!queryValidator('MapAutocompleteQuery')(input)) throw invalid('Invalid query parameters.');
    const text = String(input.q).trim().replace(/\s+/g, ' ');
    if (text.length < 2) throw invalid('Type at least 2 characters.');
    if ((input.focus_latitude === undefined) !== (input.focus_longitude === undefined)) {
      throw invalid('Supply focus_latitude and focus_longitude together.');
    }
    // Round the focus to about 1 km: nearby riders share cached results and VietMap gets a coarse position only.
    const focus = input.focus_latitude === undefined ? DEFAULT_FOCUS : {
      latitude: Number((input.focus_latitude as number).toFixed(2)), longitude: Number((input.focus_longitude as number).toFixed(2)),
    };
    const key = [text.toLowerCase(), focus.latitude, focus.longitude].join('|');
    let items = suggestions.get(key);
    if (!items) {
      items = await call(req, 'autocomplete', (provider) => provider.autocomplete(text, focus));
      suggestions.set(key, items);
    }
    res.set('Cache-Control', 'no-store').json({ items });
  });

  router.get('/maps/place', async (req, res) => {
    const input: Record<string, unknown> = { ...req.query };
    if (!queryValidator('MapPlaceQuery')(input)) throw invalid('Invalid query parameters.');
    const refId = String(input.ref_id).trim();
    if (!refId) throw invalid('Invalid query parameters.');
    let place = places.get(refId);
    if (!place) {
      const found = await call(req, 'place', (provider) => provider.place(refId));
      if (!found) throw new AppError(404, 'NOT_FOUND', 'Place not found.');
      places.set(refId, found);
      place = found;
    }
    const { name, address, display, latitude, longitude } = place;
    res.set('Cache-Control', 'no-store').json({ ref_id: refId, name, address, display, latitude, longitude });
  });

  router.post('/maps/route', async (req, res) => {
    const validate = bodyValidator('MapRouteRequest');
    if (!validate(req.body)) {
      throw invalid('Invalid route request.', validate.errors?.some((e) => /^\/(origin|destination)/.test(e.instancePath)) ? 'INVALID_COORDINATES' : 'INVALID_REQUEST');
    }
    const body = req.body as { origin: LatLng; destination: LatLng; vehicle?: Vehicle };
    const vehicle = body.vehicle ?? 'motorcycle';
    if (!inVietnam(body.origin) || !inVietnam(body.destination)) throw invalid('Routing covers Vietnam only.', 'INVALID_COORDINATES');
    const straight = meters(body.origin, body.destination);
    if (straight < 10) throw invalid('Origin and destination are the same place.', 'INVALID_COORDINATES');
    if (straight > limits.max_route_length_m) throw tooLong();

    const path = await call(req, 'route', (provider) => provider.route(body.origin, body.destination, vehicle));
    if (!path) throw invalid('No route found between these points.', 'NO_ROUTE');
    // The app sends this geometry to /route-snapshots, which accepts at most 50 km and 2000 points.
    if (path.distance > limits.max_route_length_m || path.coordinates.length > limits.max_route_points) throw tooLong();

    // Same geometry, same revision: the app keeps its offline snapshot when a re-plan returns the same route.
    const route_revision = 'vm-' + createHash('sha256').update(JSON.stringify([vehicle, path.coordinates])).digest('base64url').slice(0, 24);
    res.set('Cache-Control', 'no-store').json({
      route_revision, provider: 'vietmap', vehicle,
      paths: [{ distance: path.distance, time: path.time, bbox: path.bbox,
        points: { type: 'LineString', coordinates: path.coordinates }, instructions: path.instructions }],
    });
  });

  return router;
}
