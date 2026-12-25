# StreetEye API

[Kết quả kiểm thử và hướng dẫn nghiệm thu trên APK](backend/VALIDATION.md)

**API demo cho Android** · [https://streeteye-api.onrender.com](https://streeteye-api.onrender.com/health/ready) · [Swagger UI](https://streeteye-api.onrender.com/docs/) · [OpenAPI JSON](https://streeteye-api.onrender.com/openapi.json)

Đặt base URL là `https://streeteye-api.onrender.com`. Các route nghiệp vụ bắt đầu bằng `/api/v1`. Dùng `data_mode=demo` khi API yêu cầu. Không thêm `/health/ready` hoặc `/docs` vào base URL.

Service cho ứng dụng Android StreetEye. Express 5 xử lý HTTP, TypeScript kiểm tra kiểu, `pg` gọi PostgreSQL/PostGIS trên Supabase. Supabase Auth cấp JWT. Backend kiểm tra chữ ký, phiên và quyền contributor trong DB. Dữ liệu demo ở ĐHQG TP.HCM và Quận 10 là dữ liệu tổng hợp.

## Chạy từ repo

Dùng Node.js 24 và npm. Trong PowerShell có thể dùng `npm.cmd` thay cho `npm`.

```sh
cd backend
npm ci
npm run check
npm run dev
```

Không cần khóa để kiểm thử đơn vị, xem [Swagger UI](http://127.0.0.1:3000/docs/) hoặc [OpenAPI](backend/src/docs/openapi.json). Khi thiếu DB, `GET /health` vẫn kiểm tra tiến trình, còn `GET /health/ready` chưa sẵn sàng. Chạy `npm run mock` trên cổng 3001 khi chỉ cần dữ liệu giả. Build thật dùng `npm run build` rồi `npm start`.

## Kết nối Supabase

1. Sao chép `backend/.env.example` thành `backend/.env` nếu máy chưa có file. Đặt `SUPABASE_URL` là HTTPS origin, bật Anonymous Sign-ins nếu dùng phiên khách. Dùng khóa ký ES256/RS256. Giữ đồng hồ tự đồng bộ.
2. Máy quản trị dùng `DIRECT_URL` session pooler 5432. Mã hóa ký tự đặc biệt trong mật khẩu theo URL. Giữ `DB_SSL=verify-full`, đặt `DB_SSL_CA_PATH=certs/server-ca.crt` nếu cần CA của dự án. Không thêm tham số SSL vào URL.
3. Với DB mới, chạy `npm run db:status`, `npm run db:dry-run`, kiểm tra thay đổi rồi `npm run db:migrate`. Lần đầu cấp role, đặt URL pooler 6543 trong `DATABASE_URL` theo mẫu rồi dùng `npm run db:runtime` để cập nhật login hạn chế trong .env. Với DB đã cấp role, dùng URL hạn chế sẵn có. Chạy `npm run db:verify` và `npm run db:ready`.
4. Chọn `DATA_MODE=demo`, chạy `npm run db:seed` để nhập các tuyến còn thiếu. Sau 24 giờ, chạy `npm run db:refresh-demo` trước lượt demo mới. Lệnh chỉ thêm đợt mới cho điểm mẫu hết hạn, giữ nguyên mốc rẽ và lịch sử. API có thể trả `alert_eligible=true` cho điểm `pending`. Khi đó ứng dụng cần giữ nhãn chưa xác minh.

Tệp mẫu có ba tuyến trong hai khu vực. Tuyến `bk` khớp 28 tọa độ của [DemoTrip.q10 trên Mobile](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/blob/e250b71cc0343c2a8b78ccc86ab32fa0962caf1f/lib/services/demo/demo_trip.dart), từ cổng Bách Khoa đến 300 Tô Hiến Thành. Dùng `route_revision=demo-trip-q10-1` để đối chiếu. Tuyến `q10` cũ vẫn phục vụ các bài thử trước đó. Hai tuyến có thể cùng thấy một điểm trong hành lang tìm kiếm. Tọa độ và mức độ các chướng ngại chỉ dùng để mô phỏng.

## Tích hợp Android

Ứng dụng Flutter đọc `STREETEYE_API`, `STREETEYE_DATA_MODE=demo`, `STREETEYE_SUPABASE_URL` và `STREETEYE_SUPABASE_ANON_KEY` khi build. Dùng publishable key của cùng dự án Supabase, bật đăng nhập ẩn danh. Chỉ truyền cấu hình phía client vào app. Giữ tệp môi trường máy chủ ở backend.

- Trỏ base URL tới host chạy API. Emulator Android mặc định có thể dùng `http://10.0.2.2:3000` khi cấu hình debug cho phép. Bản phát hành dùng HTTPS. Lấy access token từ Supabase Auth phía app, truyền `Authorization: Bearer <access_token>` cho `/me`, báo cáo, ảnh riêng và xác nhận. Không dùng publishable key thay access token.
- Đọc `GET /api/v1/config`. P1 cung cấp tuyến GeoJSON và hướng rẽ cho `POST /api/v1/route-snapshots`. Tọa độ theo thứ tự kinh độ, vĩ độ. StreetEye trả hazard và cue dọc tuyến. Việc tính đường đi thuộc phía bản đồ. P3 chỉ cảnh báo khi đủ điều kiện và chưa hết hạn.
- P2/P4 tạo UUID cho mỗi sự kiện trước khi lưu cục bộ. Gửi `POST /api/v1/reports` hoặc `POST /api/v1/hazards/{hazard_id}/verifications`. Giữ nguyên UUID, thời điểm quan sát, payload và chủ phiên khi thử lại. 201 tạo mới, 200 phát lại biên nhận, 409 xung đột nội dung. Đọc lại qua `GET /api/v1/reports/{report_id}`. Biên nhận thành công có thể kèm `needs_review`.
- Import [Postman Collection](backend/data/StreetEye.postman_collection.json). Đặt biến môi trường cục bộ `baseUrl`, `accessToken`. Chạy nhóm 01 rồi 02 trên DB demo. Nhóm 02 ghi dữ liệu. Nhóm 03 thao tác riêng với JPEG tối đa 2 MiB, `photoKey` UUID và URL ảnh đã duyệt còn hạn. Không xuất môi trường chứa token.
- Tham khảo [tuyến và tọa độ mẫu](backend/data/demo.json). Sau build, chạy `node scripts/catalog-smoke.mjs`, `npm run offline:smoke` và `node scripts/contribution-lock-smoke.mjs` lần lượt trên demo. `npm run auth:live` cần `SUPABASE_PUBLISHABLE_KEY`, tạo và dọn tài khoản thử. Không chạy các lệnh thử ghi này trên dữ liệu thực.

### Kiểm tra phiên và report qua HTTP

Chạy `npm run integration:live` trên máy quản trị với môi trường demo, Supabase thật và đăng nhập khách đã bật. Lệnh mở server loopback, tạo tài khoản thử đánh dấu riêng, gọi `/me` đồng thời, refresh, đọc tuyến và dùng JWT vừa cấp để tạo, gửi lại và đọc report. Mỗi request có mã đối chiếu riêng. Giao dịch ghi dùng kết nối role runtime và được rollback trước khi dọn tài khoản. Nếu bị ngắt, dùng `npm run auth:live -- --cleanup-run <runId>` với đúng mã lượt thử. Lệnh chỉ kiểm tra luồng backend. Để chứng minh lưu bền trên APK, cần đọc lại một report demo đã commit sau khi đóng và mở app.

### Phân loại sau chuyến đi

Từ API 0.4.0 và migration 009, `GET /api/v1/reports/{report_id}` trả thêm `classification`. Nếu báo nhanh của mình còn loại `unknown` và chưa qua `editable_until`, gọi `PATCH /api/v1/reports/{report_id}` kèm Bearer token và JSON `{"hazard_type":"pothole"}`. Ba loại là `pothole`, `flood`, `roadwork`. Mốc 30 phút tính từ `received_at` được công bố qua `experimental.report_type_edit_window_seconds` của config.

Máy chủ trả 200 cho lần sửa đầu và lần lặp lại cùng lựa chọn. Trả 409 với `REPORT_ALREADY_CLASSIFIED` khi đổi lần nữa hoặc với `EDIT_WINDOW_CLOSED` khi đã hết hạn. Đọc hoặc sửa báo cáo của người khác nhận 404. Quan sát và biên nhận ban đầu vẫn giữ nguyên. Ứng dụng dùng `classification.hazard_type` để hiển thị loại hiện tại.

Chỉ đổi điểm trên bản đồ khi đó là điểm chưa rõ loại, đang chờ, còn hạn, do duy nhất báo cáo này tạo, chưa có phiếu và không xung đột với điểm cùng loại gần đó. Trường `applied_to_hazard` cho biết kết quả. Nếu điểm được đổi, hệ thống tính lại hạn từ lúc quan sát và chấm điểm lại. Báo cáo thiếu độ chính xác GPS vẫn chờ xem xét.

## Xử lý bằng chứng

Migration 008 giữ bán kính tìm ứng viên 20 m, cùng loại, còn hạn và chênh hướng tối đa 25°. Khi chỉ có một ứng viên, hai vị trí phải có sai số báo về tối đa 8 m mỗi điểm và độ lệch ngang theo cả hai hướng không quá 5 m. Nếu không chắc, server trả `needs_review` và không gắn hazard. Đây là ngưỡng thử nghiệm để giảm gộp nhầm đường song song. Chưa có bản đồ định danh từng đoạn đường để phân biệt đường sát nhau hoặc khác cao độ.

Điểm exp-v1 lấy bằng chứng hợp lệ mới nhất của từng người, giảm trọng số theo thời gian và sai số GPS. Từ hai người ủng hộ và 60 điểm mới chuyển active. Một phiếu đã hết không tự ẩn điểm active. Hết hạn bằng chứng khác với có xác nhận đã xử lý. Mỗi lượt khởi động server và mỗi phút có một lần thử tính lại tối đa 50 điểm đến hạn. DB giới hạn tần suất tính theo từng điểm và khóa job chạy đồng thời.

Ảnh của báo cáo chỉ công khai sau khi quản trị viên kiểm tra nội dung và duyệt. URL có hạn, thu hồi duyệt sẽ chặn lần tải kế tiếp. Kiểm thử `npm run offline:smoke` bao gồm việc thu hồi ảnh, chuyển trạng thái, báo cáo đến muộn và đường song song trong giao dịch rollback.

## Dữ liệu khảo sát và ảnh mốc

Chuẩn bị tệp ngoài repo theo cấu trúc `backend/data/demo.json`. Với pilot, dùng `mode=pilot`, mã vùng riêng, polygon và tuyến đã xác nhận, vị trí từng điểm, nguồn truy vết được trong `source_ref`, thời gian ISO UTC trong `surveyed_at` và `SEED_MAINTAINER_ID` của người phụ trách. Kiểm tra thời hạn 24 giờ tính từ ngày khảo sát. Không đổi ngày để làm mới dữ liệu thật.

1. Thử `npm run db:seed:preview -- <manifest.json>`. Lệnh dùng DB thật rồi rollback. Kiểm tra lại nguồn, vị trí, góc hướng và quyền dùng ảnh trước khi chạy `npm run db:seed -- <manifest.json>`.
2. Chọn DATA_MODE trên máy quản trị. Đặt MAPILLARY_ACCESS_TOKEN trong .env cục bộ. Chạy `npm run mapillary -- cues` rồi `npm run mapillary -- discover <cue_id>`. Kiểm tra thủ công nhánh rẽ, mốc và tác giả của ảnh đủ điều kiện trước khi chạy `npm run mapillary -- approve <cue_id> <image_id>`.
3. Chạy `npm run mapillary:watch` trên máy quản trị để gia hạn URL ảnh đã duyệt mỗi 10 phút trong lúc tiến trình hoạt động. Dùng `-- --once` để chạy một lượt. Khi mất ảnh hoặc liên kết hết hạn, app dùng hướng dẫn chữ. Đừng lưu thumbnail Mapillary ngoại tuyến.

## Theo dõi lỗi API

Server ghi một dòng JSON `http.request` cho mỗi request, dùng tên thao tác OpenAPI, mã HTTP, thời gian xử lý, cờ hủy, cờ replay và mã lỗi. Dùng `X-Request-Id` để đối chiếu với P3. Không ghi URL, tọa độ, token, nội dung báo cáo hoặc ảnh vào log ứng dụng. Không đưa log thô từ nền tảng vào repo.

Chọn khoảng thời gian và phiên bản đã chạy, xuất log ứng dụng dạng JSON từng dòng về máy rồi dùng PowerShell từ thư mục backend.

```powershell
Get-Content -Encoding utf8 .\server.log | npm.cmd run --silent metrics
```

Đọc riêng từng thao tác. `total` gồm cả lượt hủy, `completed` là số phản hồi đã gửi xong. `p95Ms` tính trên các lượt hoàn tất, không bao gồm thời gian chờ mạng hoặc khởi động trước khi request tới Express. `http5xx / completed` phản ánh tỷ lệ lỗi server khi mẫu khác 0. Phân tích 4xx, 429, hủy và replay riêng. `ignored` đếm các dòng có http.request nhưng không lọc được thành thao tác API. Lượt gửi lại không phải người dùng mới. Lỗi mạng không tới server phải đối chiếu với số liệu do P3 thu trên thiết bị.

## Kiểm tra thay đổi

### Render Free

Tạo Blueprint từ [render.yaml](render.yaml) tại thư mục gốc repo nhánh main. Kết nối GitHub, chọn gói Free. Trong Dashboard nhập ba giá trị riêng cho service.

| Biến | Nguồn |
| --- | --- |
| `DATABASE_URL` | URL transaction pooler của **streeteye_backend** đã được kiểm tra |
| `SUPABASE_URL` | Origin HTTPS của dự án Supabase |
| `DB_SSL_CA_PEM` | Toàn bộ nội dung chứng thư `backend/certs/server-ca.crt` gồm dòng BEGIN và END |

Giữ `DIRECT_URL`, khóa quản trị và token Mapillary trên máy quản trị. Render cấp PORT. Sau khi deploy, chạy từ backend `npm run deploy:smoke -- https://<host-thật>` để kiểm tra readiness, chặn phiên thiếu JWT và tuyến ở cả hai vùng. Chỉ đưa origin đã kiểm tra vào bản APK. Dịch vụ [Free có thể ngủ sau 15 phút](https://render.com/docs/free). Hiển thị trạng thái chờ khi mở app, cho thử lại với cùng khóa sự kiện nếu mất phản hồi. Job định kỳ trong server dừng khi service ngủ.

### CI

Header `X-StreetEye-Revision` lấy SHA từ [môi trường Render](https://render.com/docs/environment-variables). Để đối chiếu phiên bản chạy `npm run deploy:smoke -- https://streeteye-api.onrender.com <SHA-40-ký-tự>`. Lệnh `npm run auth:render` trên máy quản trị kiểm tra đăng nhập khách, refresh, phản hồi khi gửi report trống và logout trên đúng dịch vụ này. Tài khoản thử được dọn sau lượt kiểm tra.

[GitHub Actions](.github/workflows/backend.yml) chạy cài đặt từ lockfile, typecheck, test, build và so sánh OpenAPI khi push main hoặc mở PR. Không dùng thông tin Supabase trong CI. Kết quả chạy với dịch vụ thật cần ghi riêng. Mỗi đợt phát hành ghi commit backend cùng phiên bản APK sau khi kiểm thử tích hợp.
