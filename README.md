# backend_navilearn

API NaviLearn — Node.js + Express + MongoDB (Mongoose) + Zod + JWT. Xem quy tắc cấu trúc/thêm module tại [`../docs/CODE_RULES.md`](../docs/CODE_RULES.md).

## Chạy

```bash
cp .env.example .env   # chỉnh MONGODB_URI, JWT secrets
npm install
npm run dev             # http://localhost:5000, health: GET /api/v1/health
```

### Docker (chạy cả backend + frontend + MongoDB local)

Cần clone `frontend_navilearn` làm thư mục **anh em** cạnh `backend_navilearn` (cùng 1 thư mục cha):

```text
some-folder/
├── backend_navilearn/   (repo này, chứa docker-compose.yml)
└── frontend_navilearn/
```

```bash
cd backend_navilearn
cp .env.example .env    # điền MONGODB_URI, JWT secrets, ... của riêng bạn
docker compose up --build
```

- Frontend: http://localhost:3000, Backend: http://localhost:5000, Mongo (container local): `localhost:27019`.
- Thiếu `.env` → container backend vẫn chạy nhưng crash với lỗi `Invalid environment variables: ...` — quay lại bước `cp .env.example .env`.
- Lệnh có thể là `docker-compose` (bản cũ, gạch ngang) hoặc `docker compose` (bản mới trong Docker Desktop) tuỳ máy.

## Đăng nhập bằng Google

Tạo OAuth client loại **Web application** trong Google Auth Platform. Thêm địa chỉ
frontend vào **Authorized JavaScript origins**. Khi chạy Vite mặc định, thêm
`http://localhost` và `http://localhost:5173`. Với Docker Compose, dùng thêm
`http://localhost:3000`. [Hướng dẫn của Google](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

Điền cùng một Client ID vào `GOOGLE_CLIENT_ID` trong `.env` backend và
`VITE_GOOGLE_CLIENT_ID` trong `.env` frontend, rồi khởi động lại hai ứng dụng.
Docker Compose truyền Client ID từ `.env` backend cho frontend khi build. Luồng
popup chỉ dùng Client ID.

Tài khoản mới tạo qua Google có vai trò sinh viên. Nếu đã có tài khoản NaviLearn,
đăng nhập bằng email và mật khẩu rồi đến mục **Liên kết tài khoản Google** trong **Hồ sơ**.

## Sao lưu dữ liệu quản trị

Các API `/api/v1/data-ops/*` chỉ cho Admin. Để tạo và khôi phục bản sao, đặt
`BACKUP_ENCRYPTION_KEY` trong `.env` thành 64 ký tự hex (32 byte). Có thể tạo khóa bằng
`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Giữ khóa này ở nơi
an toàn: mất khóa sẽ không giải mã được các bản sao cũ. Không commit khóa vào Git.

Bản sao mã hóa gồm MongoDB (dữ liệu và chỉ mục) cùng các tệp trong `STORAGE_UPLOAD_DIR`.
Tệp bản sao nằm ở `STORAGE_UPLOAD_DIR/backups`; cần sao chép thư mục này và khóa mã hóa sang
nơi lưu trữ an toàn khác nếu muốn chống mất máy chủ. Khôi phục tạo cơ sở dữ liệu
`restore_<backupId>` và thư mục `STORAGE_UPLOAD_DIR/restored/<backupId>` để kiểm tra trước;
API không ghi đè dữ liệu đang phục vụ. Giới hạn kích thước bản sao có thể khôi phục là 100 MB.

Kiểm thử độc lập: `node scripts/check-data-ops-mongo.cjs` tạo MongoDB và thư mục tải lên thử,
kiểm tra bản sao, khôi phục, rồi dọn dữ liệu thử.

## Script

| Script | Việc |
|---|---|
| `npm run dev` | chạy server (nodemon) |
| `npm run build` | lint + test (không có bước bundle) |
| `npm run lint` / `lint:fix` | ESLint `src` |
| `npm test` | Jest + Supertest |
| `npm run format` | Prettier |

## Cấu trúc

```
src/
├── server.js, app.js
├── config/        # env (Zod), db, cors, logger
├── routes/        # router tổng theo nhóm (admin/student/public/webhook)
├── middlewares/    # authenticate, authorize, validate, errorHandler...
├── modules/<module>/  # routes, validation, controller, service, model, test
├── integrations/   # mailer, storage, ai (stub)
├── jobs/, plugins/, shared/, utils/
```

Thêm module mới: copy `modules/_template` → đổi tên → chỉnh model/validation/service/controller/routes → đăng ký route → viết test. Chi tiết: [`../docs/CODE_RULES.md`](../docs/CODE_RULES.md).
