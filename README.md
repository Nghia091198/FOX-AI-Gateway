# FOX AI Gateway — V1
Bộ tài liệu bàn giao kỹ thuật, 13/12/2026. Chưa có code ứng dụng.
## Bắt đầu
Đọc AGENTS.md, docs/PRD.md, ARCHITECTURE.md, SECURITY.md, ENGINE_ADAPTER_SPEC.md, DATABASE_SCHEMA.md, EVENT_PROTOCOL.md và ACCEPTANCE_CRITERIA.md. Giao prompts/PHASE_01_GATEWAY_CORE.md cho Codex. Chỉ làm Phase 1; không triển khai Telegram, dashboard hoặc hybrid trước nghiệm thu.
## Môi trường
Linux Mint 22.3, user nghia, Node 24, 16GB RAM, i5-9400. Repo mới đề xuất ~/projects/fox-ai-gateway. 9Router local 127.0.0.1:20128; Kiro dùng auth riêng. Không sửa VPS/Nginx/DNS/9Router/Tailscale. Không đưa secret vào repo. Không chạy production project trong Phase 1.
## Thứ tự
Core → Telegram → Dashboard → Hybrid → Hardening. Security gates bắt buộc trước khi cho phép remote write, không trì hoãn đến cuối.
