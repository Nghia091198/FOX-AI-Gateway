# FOX AI Gateway — Phase 1 review build

Gateway local cho Kiro và Codex. Phase 1 chỉ chạy task `read-only`; write bị chặn ở API, service và schema DB vì chưa chứng minh isolation. Chưa có Telegram, Dashboard, Hybrid, service production hoặc public ingress.

## Yêu cầu và chạy local

Node 24, npm, SQLite native addon. Đặt `GATEWAY_PROJECT_ROOT` là thư mục chứa **các test workspace riêng**, không dùng production repo. Tạo thư mục DB riêng mode `0700`, cấp token Gateway riêng dài ít nhất 32 ký tự; không đưa token vào repo. `.env.example` chỉ là danh sách biến, ứng dụng đọc environment hiện tại và không tự nạp `.env`.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run start
```

Biến bắt buộc: `GATEWAY_TOKEN`, `GATEWAY_PROJECT_ROOT`, `GATEWAY_DB`, `KIRO_BINARY`, `CODEX_BINARY`. `GATEWAY_PORT` mặc định `23100`. Service luôn bind `127.0.0.1`. `CODEX_MODELS_TOKEN` tùy chọn cho discovery từ `http://127.0.0.1:20128/v1/models`; alias được liệt kê chưa mặc nhiên được xác nhận tương thích Responses. `GATEWAY_RAW_EVENT_KEY` tùy chọn, 64 ký tự hex: bật lưu vendor event mã hóa AES-256-GCM trong DB riêng tư; mặc định không lưu raw. Raw event không có REST endpoint; dữ liệu quá 64 KiB bị bỏ, bản cũ hơn 30 ngày được dọn khi khởi động.

`better-sqlite3` dùng để chạy transaction đồng bộ và WAL trong một process; Drizzle quản lý schema/migration. Không dùng Redis/Postgres. Khi migration chưa tương thích, dừng app và khôi phục backup SQLite nhất quán trước khi khởi động lại.

## REST API

Trừ `/health`, mọi request cần `Authorization: Bearer <GATEWAY_TOKEN>`. Body tối đa 128 KiB. Mã thường gặp: `200` thành công, `201` tạo mới, `400` input không hợp lệ hoặc write bị từ chối, `401` token sai/thiếu, `404` không tìm thấy, `429` rate limit, `503` recovery bị chặn. `/health` chỉ trả `status: ok|blocked`; không chứa thông tin project. Task trả `usage: null` khi chưa có metering.

| Method | Path | Ý nghĩa |
|---|---|---|
| GET | `/health` | Trạng thái tối thiểu |
| GET, POST | `/projects` | Danh sách/đăng ký canonical workspace |
| GET | `/projects/:id/sessions` | Session đã Gateway ghi nhận cho project |
| GET | `/models?engine=kiro\|codex` | Model cache, cờ `stale` |
| POST, GET | `/tasks` | Enqueue (idempotency key) / danh sách 100 task gần nhất |
| GET | `/tasks/:id` | Task và usage snapshot cuối theo metric |
| POST | `/tasks/:id/cancel` | Hủy queued hoặc yêu cầu dừng running |
| GET | `/tasks/:id/events` | SSE, replay từ `Last-Event-ID` (sequence riêng từng task) |

Ví dụ với placeholder:

```sh
curl -H 'Authorization: Bearer YOUR_GATEWAY_TOKEN' http://127.0.0.1:23100/projects
curl -H 'Authorization: Bearer YOUR_GATEWAY_TOKEN' -H 'Content-Type: application/json' -d '{"slug":"test","name":"Test","path":"/absolute/path/to/dedicated/workspaces/test"}' http://127.0.0.1:23100/projects
curl -H 'Authorization: Bearer YOUR_GATEWAY_TOKEN' -H 'Content-Type: application/json' -d '{"projectId":"PROJECT_UUID","engine":"codex","prompt":"Summarize this workspace","permissionMode":"read-only","timeoutMs":120000,"idempotencyKey":"example-1"}' http://127.0.0.1:23100/tasks
curl -N -H 'Authorization: Bearer YOUR_GATEWAY_TOKEN' -H 'Last-Event-ID: 0' http://127.0.0.1:23100/tasks/TASK_UUID/events
```

Resume dùng `sessionId` là UUID do Gateway trả về trong `/projects/:id/sessions`, không dùng native ID trực tiếp và không fallback vào session mới nhất. Muốn đặt model tường minh, gọi `/models` trước; model chưa được discovery sẽ bị từ chối. Model override trên resume bị chặn vì chưa được chứng minh.

## Test live opt-in

Chỉ dùng Git repo test mới dưới `/tmp/fox-gateway-live-*/project`; script xác minh đường dẫn và không dùng write permission. `npm run test:live -- /tmp/fox-gateway-live-XXXXXX/project` chạy new/resume Kiro và Codex qua Gateway bằng exact session mapping. CLI auth hiện có được dùng qua môi trường tối thiểu; không sửa credential. Script không in prompt, token hay native session ID.

## Giới hạn vận hành

`cwd` không phải filesystem isolation. CLI vẫn có thể đọc dữ liệu ngoài workspace theo quyền user; vì thế chưa cho remote access hoặc write. Startup sẽ giữ queue ở trạng thái `blocked` nếu không chứng minh được process group của worker cũ đã dừng. Running task bị đánh dấu `interrupted` khi worker đã biến mất, không auto replay. Queued task vẫn tồn tại. Reboot drill của Home Server chưa được thực hiện. Xem [báo cáo Phase 1](docs/reports/PHASE_01_IMPLEMENTATION_REPORT.md).

## Phase 1.1 hardening

Bubblewrap là policy filesystem tùy chọn cho task `read-only`: đặt đồng thời `GATEWAY_BWRAP_BINARY=/usr/bin/bwrap` và `GATEWAY_WORKER_HOME_ROOT` là một thư mục riêng mode `0700`, chứa hai thư mục riêng mode `0700` tên `kiro` và `codex`. Gateway chỉ mount workspace được chọn, `/usr`, các file hệ thống tối thiểu và worker HOME riêng. HOME hiện tại, SSH, 9Router data, Gateway DB và sibling project không được mount. Network hiện phải chia sẻ với host để chạm local provider; egress control và credential provisioning còn là gate mở. Policy `workspace-write` đã có trong builder, nhưng task/API/DB vẫn từ chối write. Không coi Bubblewrap option này là production isolation đã nghiệm thu.

Terminal foundation chỉ là internal API: tmux session phải được đăng ký bằng exact `$N` ID trước khi giữ execution lock. Gateway không đụng các session chưa đăng ký, không có REST endpoint gửi terminal input. Input literal và interrupt mặc định bị từ chối; cần permission nội bộ và xác minh identity trước khi dùng. Session mất hoặc đổi identity được đánh dấu `interrupted`, không bị kill. Manual processes ngoài Gateway/registry không chịu lock này.

Backup/restore dùng SQLite online backup và kiểm tra `integrity_check`; destination phải ở thư mục riêng mode `0700` và chưa tồn tại:

```sh
GATEWAY_DB=/absolute/private/gateway.sqlite npm run backup -- backup /absolute/private/backup/snapshot.sqlite
npm run backup -- restore /absolute/private/backup/snapshot.sqlite /absolute/private/restore/gateway.sqlite
```

Recovery dành riêng cho operator, không có REST endpoint. `inspect` chỉ đọc. `confirm-stopped` chỉ hoàn tất khi worker đã được chứng minh dừng; `terminate-verified` gửi TERM/KILL **chỉ** khi PID + process start time khớp bản ghi Gateway và Gateway cũ đã dừng. Cả hai không tự replay task; khởi động lại Gateway sau recovery.

```sh
GATEWAY_DB=/absolute/private/gateway.sqlite npm run recover -- inspect TASK_UUID
GATEWAY_DB=/absolute/private/gateway.sqlite npm run recover -- terminate-verified TASK_UUID
```

Các test opt-in:

```sh
FOX_TEST_ISOLATION=1 npm test -- tests/isolation.test.ts
FOX_TEST_ISOLATION=1 FOX_TEST_NETWORK=1 npm test -- tests/isolation.test.ts
npm run test:runtime
npm run test:live-cancel -- /tmp/fox-gateway-live-XXXXXX/project
npm run test:live-isolation -- /tmp/fox-gateway-live-XXXXXX/project
```

Codex model list dùng `CODEX_MODELS_TOKEN` riêng từ environment để gọi local `/v1/models`. Alias mới chỉ ở trạng thái discovered; model chỉ được chọn tường minh sau Responses smoke bằng `GATEWAY_DB=... CODEX_MODELS_TOKEN=... npm run verify:codex-model -- MODEL_ID`. Gateway không đọc key từ 9Router database/config. Xem [báo cáo Phase 1.1](docs/reports/PHASE_01_1_HARDENING_REPORT.md). Telegram Free là yêu cầu cho Phase 2, chưa triển khai trong phase này.
