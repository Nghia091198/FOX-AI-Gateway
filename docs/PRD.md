# PRD
## Mục tiêu
Điều khiển 5–7 project local từ iPhone; chọn Kiro/Codex độc lập, duy trì nhiều session, nhận tiến trình và kết quả, hủy task; sau đó có dashboard và hybrid workflow tùy chọn. Một người dùng quản trị. Global concurrency = 1 đối với task do Gateway quản lý, không điều phối CLI chạy tay bên ngoài.
## User journey
Chọn project đã đăng ký → engine → model hoặc mặc định → new/resume session cụ thể → permission mode → prompt → xác nhận write nếu cần → queue → xem events → kết quả/Git diff → resume hoặc cancel.
## V1
Registry project, session, model; persistent queue; process supervision; normalized event log; usage; REST local; Telegram long polling; dashboard SSE; hybrid theo các bước có checkpoint. Không cloud execution, không multi-tenant, không tự deploy/commit, không tự rollback code, không retry tác vụ write tự động.
## Acceptance sản phẩm
Không nhầm session/project; một task chạy một lúc; cancel có log và giữ file đã sửa; queue sống qua restart; không leak secret; model list động; phân biệt tool failure với run failure. Không cho remote write trước security gate.
