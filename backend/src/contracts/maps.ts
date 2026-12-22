import { ref } from './schemas.js';

// OpenAPI for the VietMap proxy. Kept beside businessPaths, like photoPaths: the mock server does not serve it.

const requestId = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const json = (schema: string, examples: Record<string, unknown>) => ({ 'application/json': {
  schema: ref(schema), examples: Object.fromEntries(Object.entries(examples).map(([name, value]) => [name, { value }])) } });
const error = (description: string, ...codes: string[]) => ({ description,
  content: json('Error', Object.fromEntries(codes.map((code) => [code, { error: { code, message: 'Ví dụ: ' + code, requestId } }]))) });
const common = {
  '422': error('Tham số sai', 'INVALID_REQUEST'),
  '429': error('Tạm dừng để giữ hạn mức VietMap (theo phút hoặc theo ngày)', 'RATE_LIMITED'),
  '503': error('Chưa cấu hình VIETMAP_API_KEY, hoặc VietMap lỗi hay quá thời gian', 'MAPS_UNAVAILABLE'),
};

export const mapExamples = {
  suggestions: { items: [
    { ref_id: 'auto:example-bk-cs1', name: 'Trường Đại học Bách khoa - Cơ sở 1', address: 'Phường Diên Hồng, Thành phố Hồ Chí Minh',
      display: 'Trường Đại học Bách khoa - Cơ sở 1, 268 Lý Thường Kiệt, Phường Diên Hồng, Thành phố Hồ Chí Minh' },
  ] },
  place: { ref_id: 'auto:example-bk-cs1', name: 'Trường Đại học Bách khoa - Cơ sở 1', address: '268 Lý Thường Kiệt',
    display: 'Trường Đại học Bách khoa - Cơ sở 1, 268 Lý Thường Kiệt, Phường Diên Hồng, Thành phố Hồ Chí Minh',
    latitude: 10.7725, longitude: 106.6580 },
  routeRequest: { vehicle: 'motorcycle', points_encoded: false,
    origin: { latitude: 10.7680, longitude: 106.6668 }, destination: { latitude: 10.7725, longitude: 106.6580 } },
  route: { route_revision: 'vm-3q2b8cXkqT0w1uV9yZr4pA5e', provider: 'vietmap', vehicle: 'motorcycle', paths: [{
    distance: 1180.4, time: 212000, bbox: [106.6580, 10.7680, 106.6668, 10.7725],
    points: { type: 'LineString', coordinates: [[106.6668, 10.7680], [106.6631, 10.7702], [106.6580, 10.7725]] },
    instructions: [
      { distance: 520.2, time: 94000, sign: 0, interval: [0, 1], text: 'Đi thẳng trên Đường 3 Tháng 2', street_name: 'Đường 3 Tháng 2', heading: 302.1 },
      { distance: 660.2, time: 118000, sign: 2, interval: [1, 2], text: 'Rẽ phải vào Lý Thường Kiệt', street_name: 'Lý Thường Kiệt', heading: null },
      { distance: 0, time: 0, sign: 4, interval: [2, 2], text: 'Đến nơi', street_name: '', heading: null },
    ],
  }] },
};

const operation = (operationId: string, summary: string, description: string) =>
  ({ operationId, tags: ['Maps'], security: [], 'x-implementation': 'implemented', summary, description });

export const mapPaths = {
  '/api/v1/maps/autocomplete': { get: {
    ...operation('searchPlaces', 'Gợi ý địa điểm tiếng Việt (VietMap Autocomplete v4)',
      'Gọi khi người dùng bấm Tìm, không gọi theo từng phím. Kết quả không có tọa độ: lấy tọa độ qua /maps/place bằng ref_id. ' +
      'Không cần đăng nhập. focus làm tròn khoảng 1 km; thiếu focus thì ưu tiên TP.HCM. Server cache 10 phút và không ghi log nội dung tìm kiếm.'),
    parameters: [
      { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 200 } },
      { name: 'focus_latitude', in: 'query', required: false, schema: { type: 'number', minimum: -90, maximum: 90 } },
      { name: 'focus_longitude', in: 'query', required: false, schema: { type: 'number', minimum: -180, maximum: 180 } },
    ],
    responses: { '200': { description: 'Tối đa 10 gợi ý; mảng rỗng là không tìm thấy', content: json('MapSuggestionList', { default: mapExamples.suggestions }) }, ...common },
  } },
  '/api/v1/maps/place': { get: {
    ...operation('getPlace', 'Tọa độ của một gợi ý (VietMap Place v4)',
      'Gọi một lần sau khi người dùng chọn gợi ý, với ref_id nguyên văn. Server cache 24 giờ.'),
    parameters: [{ name: 'ref_id', in: 'query', required: true, schema: { type: 'string', minLength: 1, maxLength: 500 } }],
    responses: { '200': { description: 'Địa điểm', content: json('MapPlace', { default: mapExamples.place }) },
      '404': error('Không có địa điểm cho ref_id này', 'NOT_FOUND'), ...common },
  } },
  '/api/v1/maps/route': { post: {
    ...operation('planRoute', 'Tuyến cho xe máy (VietMap Route v4)',
      'Trả paths[0] theo định dạng Route v4 với points là GeoJSON [lng,lat], distance tính bằng mét, time tính bằng mili giây. ' +
      'App chuyển instructions thành maneuver rồi gửi /route-snapshots, nên tuyến dài hơn 50 km hoặc quá 2000 điểm trả 413. ' +
      'route_revision giống nhau khi hình tuyến giống nhau.'),
    requestBody: { required: true, content: json('MapRouteRequest', { default: mapExamples.routeRequest }) },
    responses: { '200': { description: 'Một tuyến', content: json('MapRoute', { default: mapExamples.route }) },
      '413': error('Tuyến dài hơn 50 km hoặc quá 2000 điểm', 'ROUTE_TOO_LARGE'),
      ...common, '422': error('Tham số sai, ngoài Việt Nam, trùng điểm hoặc không có tuyến', 'INVALID_REQUEST', 'INVALID_COORDINATES', 'NO_ROUTE') },
  } },
};
