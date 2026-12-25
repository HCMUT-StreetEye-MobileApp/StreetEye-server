# StreetEye · Nghiệm thu backend cho Assignment 3

## Đối chiếu bản Android và các môi trường ngày 25/12/2026

[Bản Android ad852ab](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/actions/runs/51730035255) tải từ GitHub Actions có SHA-256 `67a5e0377e58b06aa8dfdc3766a1e73799e215256b65ecd0402804712807bb20` khớp công bố. Tệp chứa gói `vn.hcmut.streeteye`. Kiểm tra tĩnh ba kiến trúc cho thấy địa chỉ API của APK khác cấu hình P5. Chưa cài tệp trên thiết bị.

| Lượt đọc ngay trước khi thêm giới hạn VietMap | ĐHQG | Quận 10 cũ | Bách Khoa | Gợi ý “Bach Khoa” |
| --- | --- | --- | --- | --- |
| [Render P5](https://streeteye-api.onrender.com/health/ready) | 2 điểm | 3 điểm | 3 điểm | 503 MAPS_UNAVAILABLE |
| [Render ghi trong APK](https://streeteye-api-5zc3.onrender.com/health/ready) | 0 điểm | 0 điểm | 3 điểm | 200, 10 kết quả |

Cả hai dịch vụ trả một mốc cho mỗi tuyến. Các lượt đọc trên dùng HTTPS công khai. Chỉ môi trường P5 được đối chiếu với DB bằng quyền quản trị. Để kiểm tra lại, chạy `npm run deploy:smoke -- <origin>` với đúng địa chỉ. Nếu thiếu điểm, người quản trị DB tương ứng kiểm tra `db:status`, nguồn dữ liệu, chế độ demo và hạn điểm trước khi dùng `npm run db:refresh-demo`. Không chuyển JWT giữa hai hệ thống. Bản Mobile này dùng OSRM để lập tuyến. Kết quả gợi ý trên chỉ kiểm tra API VietMap trực tiếp.

[PR 2 của canxphung](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-server/pull/2) bổ sung bản đồ, kiểm duyệt ảnh và sửa quyền trigger. Trước migration 011, báo cáo đủ điều kiện tạo điểm gặp SQLSTATE 42501 khi kiểm tra ràng buộc cuối giao dịch, API trả 503. Trường hợp thiếu sai số GPS ở lượt thử Dart dưới đây không kích hoạt lỗi này. Chạy lại `node scripts/contribution-smoke.mjs --preview-pending` rồi `npm run offline:smoke` sau 010 và 011 đều đạt, gồm cả kiểm tra ràng buộc bằng role runtime, từ chối người không có quyền, duyệt và thu hồi ảnh. Giao dịch thử đã hoàn tác.

P5 bổ sung bộ đếm theo ngày trên DB và giới hạn từng máy. Bộ kiểm tra đạt 108/108 ca Node.js, 18 ca cấu trúc DB và 7 ca về xác thực, phân quyền khi chạy thử migration 012. Bộ kiểm tra dùng nhà cung cấp mô phỏng cho lỗi, giới hạn và thử lại. Không suy ra khả năng chịu tải thực tế từ các kết quả này.

Nhánh thử Mobile cục bộ dựa trên ad852ab giữ Sentry của nhóm, thêm đối chiếu mã yêu cầu khi bật cờ thử nghiệm. Flutter 3.50.4 trên Windows đạt 261/261 ca và phân tích tĩnh không phát hiện lỗi. Kết quả này không đại diện cho một lượt chạy APK trên Android.

## Kiểm tra tích hợp ngày 25/12/2026

Đối chiếu [Mobile 5128cdb](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/tree/5128cdbacbeaedaf750302dc1c126fcd4687875a) với API 0.4.0. Phần kiểm thử sau dùng dữ liệu tổng hợp.

| Phép kiểm tra | Quan sát |
| --- | --- |
| `npm run check` | TypeScript, 66/66 test, build đạt. Swagger và Postman cùng mô tả 15 thao tác trên 14 đường dẫn. |
| Supabase | Chạy thử 009 rồi rollback, 16 kiểm tra cấu trúc và 6 kiểm tra quyền đạt. Sau khi áp dụng 009 không còn migration chờ. |
| `node scripts/contribution-smoke.mjs --preview-classification` trước khi áp dụng 009 | Tạo báo nhanh chưa rõ loại, phân loại sau chuyến đi, đọc lại và gửi lại biên nhận cũ đạt. Đã thử khác chủ, quá hạn, đổi lần thứ hai, thiếu độ chính xác và xung đột vị trí. Giao dịch thử đã hoàn tác. Sau migration dùng `npm run offline:smoke` không kèm cờ preview. |
| Render và dữ liệu mẫu | Lần gọi đầu tới health mất 19,895 giây. API trả gói tuyến trống điểm do hết hạn. Làm mới đúng 4 điểm demo rồi kiểm tra lại, mỗi vùng có 2 điểm và 1 chỉ dẫn. Thời gian đo ở máy gọi, chưa đủ để suy ra độ trễ trung bình. |
| `npm run auth:render` | Phiên khách Supabase thật, 5 yêu cầu đồng thời cùng tài khoản, làm mới 200, báo cáo rỗng 422, đăng xuất rồi gọi lại 401. Tài khoản thử đã được dọn. |

### Đối chiếu giữa Dart, Render và Supabase ngày 25/12

[Backend 1c5256b](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-server/commit/1c5256b6750edd3ee5a37948f311d578c5c832f0) đã qua [GitHub Actions](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-server/actions/runs/51712810910). Render trả đúng mã phiên bản, DB sẵn sàng, OpenAPI 0.4.0 và cửa sổ sửa loại 1.800 giây. [Client Dart của nhóm](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/blob/5128cdbacbeaedaf750302dc1c126fcd4687875a/lib/services/offline/streeteye_api.dart) chạy trên máy tính và gọi HTTPS trực tiếp. Hẹn giờ từ phía client đến khi nhận được header. Mỗi dòng dưới đây là một lần gọi trong cùng lượt thử, chưa có thống kê về người dùng thực.

| Thao tác | HTTP | Thời gian | Kết quả |
| --- | --- | --- | --- |
| Cấu hình | 200 | 436 ms | Client đọc được thời hạn |
| Tuyến ĐHQG | 200 | 692 ms | Đúng revision, 2 điểm, 1 mốc |
| Tuyến Quận 10 | 200 | 712 ms | Đúng revision, 2 điểm, 1 mốc |
| Báo nhanh hết giờ | 201 | 1.101 ms | Một quan sát demo thiếu sai số, không tạo điểm trên bản đồ |
| Đọc báo cáo | 200 | 300 ms | Chưa rõ loại, cho phép sửa |
| Chọn ngập | 200 | 304 ms | Đã lưu loại mới |
| Tạo lại client và gửi lại quan sát | 200 | 399 ms | Biên nhận cũ, có cờ replay |
| Đọc lại phân loại | 200 | 287 ms | Loại gốc chưa rõ, loại hiện tại là ngập |
| Chọn lại ngập | 200 | 354 ms | Nội dung phản hồi giữ nguyên |
| Đổi sang công trình | 409 | 284 ms | `REPORT_ALREADY_CLASSIFIED` đúng dự kiến |

Một kết nối DB riêng chạy [truy vấn đối chiếu](scripts/report-evidence.sql) sau khi ghi và xác nhận `reports=1, receipts=1, matches=1`. Đã dọn riêng tài khoản và dữ liệu thử. Kết quả xác nhận lưu bền qua API trong lượt thử. Chưa kiểm tra việc đóng, mở lại APK hoặc khôi phục phiên trên điện thoại.

Trên Windows, đồng hồ chậm xấp xỉ 11 giây. Yêu cầu local với token mới trả 401. Bản thử chờ 14 giây sau mỗi lần cấp token đã chạy đạt luồng đăng nhập, đọc tuyến, tạo, gửi lại, đọc báo cáo, rollback và đăng xuất với dung sai 5 giây. Luồng trực tiếp trên Render đạt ngay, không cần thêm thời gian chờ.

### Đồng bộ với [Mobile PR 27](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/pull/27)

Sau khi PR được gộp, nhập thêm tuyến `bk` theo [kịch bản Bách Khoa](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/blob/e250b71cc0343c2a8b78ccc86ab32fa0962caf1f/lib/services/demo/demo_trip.dart). PostGIS xác nhận đa giác bao trọn tuyến. Chạy thử lại sau khi nạp cho 0 tuyến mới, bỏ qua cả 3. Kiểm tra phân trang, bán kính, tách chế độ dữ liệu và ghép chỉ dẫn bằng `node scripts/catalog-smoke.mjs` đều đạt.

| Tuyến mẫu | Điểm trả về trên Render | Mốc rẽ | Đối chiếu |
| --- | --- | --- | --- |
| `dhqg` | 2 | 1 | Giữ nguyên hai điểm gốc |
| `q10` | 3 | 1 | Hai điểm gốc và một điểm công trình nằm trong hành lang chung với tuyến Bách Khoa |
| `bk` | 3 | 1 | Ổ gà, công trình, ngập. Đúng chỉ dẫn rẽ trái vào Tô Hiến Thành. Điểm đến trả `NO_ELIGIBLE_CUE` nên dùng lời báo đến nơi của app |

Tổng cộng có 7 điểm mẫu riêng biệt. [Bài thử triển khai](scripts/deploy-smoke.mjs) kiểm tra loại và vị trí từng điểm, mã phiên bản tuyến, nội dung chỉ dẫn, điểm đến và điều kiện lưu ảnh ngoại tuyến.

ĐHQG và tuyến Quận 10 ban đầu chưa có ảnh đạt yêu cầu. Tại mốc mới, sau khi xem các ảnh cùng hướng, chọn [ảnh ban ngày của sg_front_1 / Mapillary (CC BY-SA)](https://www.mapillary.com/app/?pKey=606153098457223) cho **demo**. Camera hướng 159°, cách mốc khoảng 32 m, thấy đèn tín hiệu và tòa nhà xanh trắng phía đối diện. Yêu cầu trực tuyến `c90fcb1a-7f84-43af-bcb6-cf24a3e01bf2` trả ảnh kèm ghi công và `offline_allowed=false`. Yêu cầu ngoại tuyến `5daa3a42-0a61-4bb2-8bc5-729712151e50` giữ chỉ dẫn chữ và bỏ ảnh. Liên kết ảnh có hạn tối đa một giờ. Chạy `npm run mapillary:watch -- --once` trước buổi thử và giữ tiến trình `npm run mapillary:watch` trên máy quản trị nếu thử lâu. Chưa có khảo sát thực địa.

Trên Windows, nhánh thử cục bộ của Mobile dựa trên `e250b71` đã qua 234/234 kiểm thử Flutter và phân tích tĩnh. Nhánh này bổ sung cách ghi mã đối chiếu HTTP khi cần và khắc phục lỗi dọn SQLite trong bộ test. Chưa có bằng chứng hiển thị ảnh hoặc đồng bộ hàng đợi trên thiết bị.

### Liên hệ với các issue Mobile

- [#21](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/issues/21) và [#25](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/issues/25) liên quan đến lựa chọn tuyến. API phản hồi theo `route_revision` mà client gửi. Client cần bỏ phản hồi cũ và giữ đúng tuyến khi mất mạng.
- [#24](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/issues/24) liên quan đến thời điểm hiện phiếu. Máy chủ đánh dấu `TOO_FAR` nếu khoảng cách vượt 30 m cộng sai số GPS hợp lệ. Đã thử ở khoảng 95 m với sai số 4 m, phiếu không được tính điểm. Thử ở đúng vị trí thì được tính.
- [#26](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-mobile/issues/26) liên quan đến hàng đợi. API đặt `Retry-After` mặc định 5 giây cho lỗi 503 và 60 giây cho 429, giữ nguyên giá trị đã chỉ định. Kiểm thử có trường hợp 300 giây. Phía app cần kiểm tra thời điểm gửi lại.

## Biên bản ngày 13/12/2026 · P5 · Môi trường demo

Máy Windows, Node.js 24, Express 5 và Supabase thật. Các ca kiểm tra HTTP chạy trên loopback và trên [API Render](https://streeteye-api.onrender.com/health/ready) theo từng môi trường ghi bên dưới. Chưa có APK Android 13 để kiểm thử trên thiết bị.

## Kết quả có thể kiểm tra lại

Chạy từ thư mục `backend`. Dùng Node.js 24, `npm ci` và thiết lập theo [README](../README.md). [GitHub Actions](https://github.com/HCMUT-StreetEye-MobileApp/StreetEye-server/actions/workflows/backend.yml) lưu kết quả build và test độc lập với máy phát triển. Các ca dùng Supabase thật chạy riêng, ngoài CI.

| Lệnh hoặc tình huống | Kết quả mong đợi | Quan sát |
| --- | --- | --- |
| `npm run check` | Typecheck, test và build thành công | 63/63 đạt, có kiểm tra Postman với OpenAPI và lọc dữ liệu nhạy cảm khỏi log |
| `npm run db:verify` | Schema, phân quyền, API sẵn sàng | 8 migration đã áp dụng, 0 chờ, 16 kiểm tra schema và 6 kiểm tra quyền đạt, readiness 200 |
| `npm run db:refresh-demo` hai lần | Không nhân đôi điểm còn hạn | Thêm 4 đợt minh họa, chạy lại bỏ qua cả 4. Không thay lịch sử cũ |
| `node scripts/catalog-smoke.mjs` | Phân trang, chi tiết, tuyến, cách ly dữ liệu và fallback | Đạt ở ĐHQG và Quận 10. Mỗi tuyến thử có 2 điểm mẫu, 1 mốc |
| `npm run integration:live` trên loopback | Một danh tính, xác thực và biên nhận nhất quán | JWT Supabase ES256, 5 lượt /me đồng thời tạo 1 contributor, refresh 200, sau logout 401. Đọc tuyến 200, tạo 201, gửi lại 200, đọc lại 200. Rollback thành công và dọn 1 tài khoản thử |
| `npm run offline:smoke` | Không nhân đôi báo cáo sau khi mở lại hàng đợi SQLite, giữ nội dung ban đầu | Đạt với client tham chiếu, cùng ID đổi nội dung nhận 409. Ca Post-Ride giữ thời gian quan sát, snapshot mới thay cache cũ |
| Điểm tin cậy, ảnh, phân biệt điểm gần nhau | Một người không đủ kích hoạt. Thu hồi ảnh chặn truy cập. Không tự động gộp ca lệch ngang | Ca thử chuyển pending → active → disputed trên điểm active → resolved. Điểm hết hạn thử riêng trả expired. URL đã thu hồi trả 404. Mẫu cùng hướng dọc tuyến được gộp, mẫu lệch ngang và mẫu sai số lớn cần duyệt |
| `node scripts/contribution-lock-smoke.mjs` | Hai lượt ghi cùng sự kiện không tạo hai kết quả | Lượt thứ hai chờ khóa, ghi sau khi lượt đầu rollback và nhận đúng biên nhận khi thử lại |
| `node scripts/mapillary-live-smoke.mjs` và discover | Kiểm chứng nguồn, chỉ dùng ảnh phù hợp | Đọc được JPEG đối chứng. Hai mốc demo có 0 ứng viên phù hợp. Giữ chỉ dẫn chữ |
| `node scripts/landmark-image-smoke.mjs` | Tách ảnh được phép dùng và fallback | Đạt với fixture hoàn tác, chưa chứng minh ảnh thực địa |

### Mẫu số liệu vận hành

Bản build production chạy trên loopback với TLS xác minh CA và tài khoản DB hạn chế. Tổng hợp log của đúng một lượt thử gồm 6 request, có 5 phản hồi 200, 1 phản hồi 401 chủ động thử thiếu token, 0 lỗi 5xx và 0 lượt hủy. Hai request snapshot ghi nhận p95 phía server 1001 ms. Cỡ mẫu quá nhỏ để kết luận hiệu năng hoặc tỷ lệ thành công ngoài thực tế. Hai request không tương đương hai người dùng.

Mã request HTTP ở lượt tích hợp Auth trên loopback cho phép đối chiếu ba lần gọi theo thứ tự.

| Tạo báo cáo | Phát lại | Đọc lại |
| --- | --- | --- |
| `c9ba4a24-2dce-4c9c-bef1-9586e75d9db9` | `c3973529-aba7-4437-817a-5024860c52c9` | `5a4a7b4f-a6b1-42cd-825e-3da24c7e522a` |

### Kiểm tra HTTPS trên Render

- [Swagger](https://streeteye-api.onrender.com/docs/) và [OpenAPI](https://streeteye-api.onrender.com/openapi.json) trả 200. Nội dung OpenAPI trùng với artifact của repo.
- `npm run deploy:smoke -- https://streeteye-api.onrender.com` kiểm tra health, readiness và config đều trả 200. Thiếu token ở /me trả 401. Hai tuyến demo đều trả HTTP 200 với 2 điểm và 1 mốc mỗi tuyến. Lượt đo từ máy thử tới dịch vụ lần lượt là 810 ms và 705 ms. Đây là thời gian của hai request đơn lẻ.
- Request ID kiểm tra readiness là `e7ad73bf-85bd-433d-a34e-cf1520d80815`. Hai request tuyến có mã `32a03ea6-5209-455b-a28e-5ab196bb4d04` và `d9d4e21a-c4c0-425e-bf84-51c91984a859`.
- `npm run auth:render` dùng JWT thật. Năm request /me đồng thời trả về một contributor, refresh trả 200, report trống bị từ chối với 422 (request `41576351-8c46-46bd-8b41-780849eb5eea`), sau logout trả 401. Đã dọn tài khoản thử. Chưa ghi report hợp lệ từ APK lên Render.
- Truy vấn đối chiếu biên nhận trên dữ liệu thử cho kết quả 1 report và 1 receipt khớp. Đổi mã sự kiện cho 0 kết quả. Hai UUID không tồn tại cho `matched=false` và exit code 1 theo thiết kế.

## Điều kiện còn mở trước khi phát hành

| Người phối hợp | Phép thử cần chạy | Minh chứng cần giữ |
| --- | --- | --- |
| P5 | Trước khi nộp bài, kiểm tra lại SHA deploy, điểm demo còn hạn và phản hồi sau khi service ngủ | URL công khai, commit deploy, kết quả readiness và ba tuyến, thời gian khởi động lại |
| P1, P3, P4 | Cài APK trên Android 13, tắt server phát triển, mở hai tuyến, thử mất mạng và đổi tuyến | Phiên bản APK, video hoặc ảnh màn hình có mốc và trạng thái khi thiếu ảnh. Kiểm tra hết hạn cache và không ghi đè bằng tuyến cũ |
| P2, P4, P5 | Báo nhanh, tắt mạng, mở lại app, gửi lại cùng payload, xác nhận hoặc bỏ qua sau chuyến. Thử từ chối quyền GPS | Trạng thái hàng đợi và phản hồi, mã request, kết quả kiểm tra DB. Mục bỏ qua không có report |
| P2, P3, P5 | Đối chiếu sự kiện trong app với HTTP theo lần thử và khoảng giờ, phân loại 4xx, 5xx, hủy, replay | Tổng lượt, mẫu số, số lỗi, p95, phiên bản, giới hạn mẫu và quyết định cải tiến. Ẩn thông tin cá nhân |
| Nhóm và P5 | Xác minh nguồn khảo sát, hướng rẽ và quyền sử dụng ảnh trước khi chuyển sang pilot | Manifest, ngày, người rà soát, nguồn và ghi công. Nếu chưa có thì ghi rõ demo trong báo cáo |

### Chứng minh một report từ APK được lưu

1. Dùng bản APK trỏ tới HTTPS khi server phát triển đã tắt. Gửi một report demo. Ghi lại `client_event_id` từ thiết bị, `report_id` từ biên nhận và `X-Request-Id` cho từng lần gửi. Bảo quản ID đầy đủ trong hồ sơ nội bộ.
2. Mở lại app bằng cùng phiên, đọc `GET /api/v1/reports/{report_id}`. Kiểm tra `receipt.report_id` và `observation.client_event_id`. Gửi lại nguyên payload và xác nhận HTTP 200 cùng `Idempotency-Replayed: true`.
3. Từ máy quản trị đã build, đặt đúng DATA_MODE. Chạy `npm run report:evidence -- <report_id> <client_event_id>`. Lệnh chỉ đọc, đối chiếu dấu vân tay dữ liệu và biên nhận. Cần `matched=true`, `reports=1`, `receipts=1`, `matches=1`. Không dùng ID từ bài thử rollback.
4. Ghi kết quả thực tế và lỗi vào hồ sơ thử nghiệm của P4. Chốt commit backend và tag tương ứng bản APK sau nghiệm thu. Chưa tính kiểm thử tích hợp di động là hoàn tất khi chưa có kết quả trên thiết bị.
