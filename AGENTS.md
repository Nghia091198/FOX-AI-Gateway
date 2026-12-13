# Coding contract
- Codex thực hiện code và test; người dùng duyệt từng phase. Không mở rộng scope tự ý.
- TypeScript strict, Node 24, Fastify, SQLite WAL, Drizzle, Zod, Pino, Vitest. Modular monolith. Không Redis/Postgres.
- Dùng CLI thực tế, spawn argv (shell:false), cwd canonical, explicit session ID, không --last/--resume mặc định. Không --trust-all-tools hoặc bypass sandbox.
- Không sửa infra đang chạy; không sudo, không chạm ~/.ssh, ~/.9router, production repo; không in secrets. Không public port.
- Mock adapters mặc định trong test; live smoke chỉ opt-in ở test workspace. Kiro write chỉ khi isolation được chứng minh; nếu chưa, fail closed. Không giả lập PASS.
- Mỗi phase: báo cáo file thay đổi, commands/tests và kết quả thực, blockers, security gaps, hướng rollback. Không tự commit/push/deploy nếu chưa được yêu cầu.
