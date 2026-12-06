# NaviLearn Backend

NaviLearn là ứng dụng web hỗ trợ sinh viên lập kế hoạch ôn tập và quản lý tài liệu. Backend cung cấp REST API cho xác thực, môn học, lộ trình, luyện tập và quản trị. Stack gồm Node.js, Express, MongoDB, Mongoose, Zod, JWT và bcryptjs.

- [Mã nguồn frontend và hướng dẫn chạy giao diện](https://github.com/thaole-udud24/Frontend_Navilearn)
- [Bản demo trên Vercel](https://navilearn.vercel.app/)
- [Kiểm tra API trên Railway](https://backendnavilearn-production.up.railway.app/api/v1/health)

## Chạy trên máy

Yêu cầu Node.js 22.3 trở lên trong dòng 22, npm và một MongoDB local đang chạy hoặc cụm MongoDB Atlas có quyền kết nối. Dùng cơ sở dữ liệu riêng khi chạy thử hoặc tạo dữ liệu mẫu.

```powershell
git clone https://github.com/thaole-udud24/Backend_Navilearn.git
cd Backend_Navilearn
Copy-Item .env.example .env
npm install
```

Trên macOS hoặc Linux, dùng `cp .env.example .env`. Nếu PowerShell chặn `npm.ps1`, dùng `npm.cmd` thay cho `npm`.

Điền các biến trong `.env` trước khi chạy server.

| Biến môi trường | Cách cấu hình |
| --- | --- |
| `MONGODB_URI` | Chuỗi kết nối MongoDB. Với MongoDB local dùng cổng mặc định, có thể đặt `mongodb://127.0.0.1:27017/navilearn`. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Hai khóa ngẫu nhiên riêng để ký access token và refresh token. Tạo hai giá trị bằng cách chạy hai lần lệnh `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. |
| `PORT` | Mặc định `5000` khi chạy local. |
| `CORS_ORIGIN` | Origin FE được phép gọi API, ví dụ `http://localhost:5173`. |
| `FRONTEND_URL` | Địa chỉ FE để tạo link trong email, ví dụ `http://localhost:5173`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Tùy chọn. Cấu hình để gửi OTP qua email. Khi chạy `NODE_ENV=development` và chưa đặt `SMTP_HOST`, đọc mã trong log local của backend. |
| `GOOGLE_CLIENT_ID` | Tùy chọn. Dùng OAuth client loại **Web application** và đặt cùng giá trị ở FE qua `VITE_GOOGLE_CLIENT_ID`. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Cấu hình nếu demo tính năng AI chạy với Gemini. |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Tùy chọn. Cấu hình khi dùng Cloudinary. |

```powershell
npm run dev
```

Mở [http://localhost:5000/api/v1/health](http://localhost:5000/api/v1/health) để kiểm tra server trả `200`. Sau đó chạy FE ở một terminal khác.

### Tài khoản và dữ liệu mẫu

Sinh viên có thể tự đăng ký trên giao diện và nhập OTP. Với một cơ sở dữ liệu local riêng, có thể tạo admin và thêm môn, cấu trúc kiến thức, lộ trình mẫu bằng các script có sẵn. Hãy thay địa chỉ và mật khẩu ví dụ bằng thông tin demo của bạn.

```powershell
node scripts/seed-admin.js admin-demo@example.test "<mat-khau-cua-ban>" "Admin Demo"
node scripts/seed-reference-data.js admin-demo@example.test
```

Script tạo admin sẽ cập nhật mật khẩu nếu email đã tồn tại và in mật khẩu ra terminal. Chạy trên cơ sở dữ liệu demo riêng và giữ kín log chứa thông tin đăng nhập. [Script tạo admin](scripts/seed-admin.js) · [Script dữ liệu tham chiếu](scripts/seed-reference-data.js)

## Phân công theo chức năng

Mỗi dòng ghi một chức năng có luồng thêm, sửa và xóa để thành viên trình bày từ màn hình đến API và dữ liệu. Các liên kết dẫn tới commit tiêu biểu của thành viên ở cả hai repo.

| Thành viên | Chức năng CRUD | Frontend | Backend và MongoDB |
| --- | --- | --- | --- |
| Thảo (`thaole-udud24`, phụ trách repo và phát hành) | Ngân hàng câu hỏi | Form thêm/sửa, thao tác xóa, bộ lọc ở `/admin/questions`. [Commit FE](https://github.com/thaole-udud24/Frontend_Navilearn/commit/ea3b44d) | API `/question-bank-items`, kiểm tra dữ liệu câu hỏi trắc nghiệm và tự luận, lưu `QuestionItem`. [Commit BE](https://github.com/thaole-udud24/Backend_Navilearn/commit/a342e19) |
| Minh (`Minhdt-ptit25`) | Tài liệu cá nhân | Tải lên, xem, sửa thông tin và gỡ tài liệu ở `/student/my-documents`. [Commit FE](https://github.com/thaole-udud24/Frontend_Navilearn/commit/710a919) | API `/student-documents`, kiểm tra quyền theo tài khoản và môn, lưu `StudentDocumentItem`. [Commit BE](https://github.com/thaole-udud24/Backend_Navilearn/commit/f352ca2) |
| Diện (`ToanDien2007`) | Buổi học trong lộ trình | Thêm buổi, đổi trạng thái, hủy và xóa buổi ở `/student/planner`. [Commit FE](https://github.com/thaole-udud24/Frontend_Navilearn/commit/2c8390f) | API `/planning-items/:id/sessions`, kiểm tra vòng đời và trùng lịch. Buổi học được lưu trong `PlanningItem.sessions`. [Commit BE](https://github.com/thaole-udud24/Backend_Navilearn/commit/72f5312) |
| Vũ Huy (`taco29`) | Quy tắc nghiệp vụ | Form tạo/sửa, thao tác xóa và lịch sử ở `/admin/business-rule-items`. [Commit FE](https://github.com/thaole-udud24/Frontend_Navilearn/commit/f9bf773) | API `/business-rule-items`, kiểm tra giá trị và lưu lịch sử của `BusinessRule`. [Commit BE](https://github.com/thaole-udud24/Backend_Navilearn/commit/0b72f28) |

Các phần đóng góp liên quan gồm thư viện bài học và lộ trình mẫu (Thảo), xác thực và phân quyền, bản đồ kiến thức cá nhân, phân tích tài liệu (Minh), lập kế hoạch và điều chỉnh lịch học (Diện), báo cáo học tập và cấu hình AI (Vũ Huy).

## REST API và xác thực

Express gắn router dưới `/api/v1`. Middleware xác thực JWT, kiểm tra vai trò và dữ liệu theo từng route. Controller gọi service để xử lý nghiệp vụ và dùng Mongoose để đọc hoặc ghi MongoDB. Lỗi được chuyển về middleware dùng chung. [Router](src/routes/index.js) · [Middleware xác thực](src/middlewares/authenticate.js) · [Middleware xử lý lỗi](src/middlewares/errorHandler.js)

| Method và đường dẫn | Mã thành công | Chức năng |
| --- | --- | --- |
| `GET /api/v1/health` | `200` | Kiểm tra API đang chạy. |
| `POST /api/v1/auth/register` | `201` | Tạo tài khoản và gửi mã xác minh. |
| `POST /api/v1/auth/login` | `200` | Đối chiếu mật khẩu bằng bcryptjs và cấp token. |
| `POST /api/v1/auth/refresh` | `200` | Làm mới access token và xoay refresh token. |
| `GET /api/v1/student-documents` | `200` | Xem danh sách tài liệu của sinh viên. |
| `POST /api/v1/student-documents` | `201` | Tải lên một tài liệu qua `multipart/form-data`. |
| `PATCH /api/v1/student-documents/:id` | `200` | Cập nhật thông tin tài liệu. |
| `DELETE /api/v1/student-documents/:id` | `204` | Gỡ tài liệu khỏi danh sách. |

Các API được bảo vệ dùng header `Authorization: Bearer <access_token>`. Backend lưu hash của refresh token trong phiên, thu hồi phiên khi đăng xuất và kiểm tra quyền sở hữu với dữ liệu cá nhân. Hai vai trò của app là `student` và `admin`. Với Google, thêm origin FE vào **Authorized JavaScript origins**. Người dùng đã có tài khoản có thể liên kết Google trong **Hồ sơ**. [Quản lý phiên](src/modules/account/account.session.service.js) · [Hướng dẫn cấu hình Google](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)

## Mô hình dữ liệu MongoDB

| Collection | Mục đích và quan hệ |
| --- | --- |
| `users` | Tài khoản, vai trò, thông tin hồ sơ và `passwordHash`. |
| `sessions` | `user` tham chiếu `User`. Mỗi tài khoản có thể có nhiều phiên đăng nhập. |
| `studentsubjectitems` | `owner` tham chiếu `User`. Môn lấy từ danh mục có thể tham chiếu `Concept`. |
| `studentdocumentitems` | `owner` tham chiếu `User`. Tài liệu có thể gắn với `StudentSubjectItem` qua `studentSubject`. |
| `personalconcepts` | Nút kiến thức gắn với `StudentSubjectItem`. `parentNode` và `prerequisites` tham chiếu nút kiến thức cá nhân khác. |
| `planninggoals` và `planningitems` | Lộ trình `PlanningItem` có thể gắn với `PlanningGoal` qua `goal` và nhúng các buổi học trong `sessions`. |

## Sao lưu dữ liệu quản trị

Các API `/api/v1/data-ops/*` chỉ dành cho admin. Để tạo và khôi phục bản sao, đặt `BACKUP_ENCRYPTION_KEY` thành 64 ký tự hex (32 byte) trong `.env`. Có thể tạo khóa bằng lệnh sinh chuỗi ngẫu nhiên ở phần cấu hình. Giữ khóa trong kho bí mật vì cần đúng khóa để giải mã bản cũ.

Bản sao mã hóa chứa dữ liệu, chỉ mục MongoDB và tệp trong `STORAGE_UPLOAD_DIR`. Bản sao được lưu tại `STORAGE_UPLOAD_DIR/backups`. Khôi phục tạo cơ sở dữ liệu `restore_<backupId>` và thư mục `STORAGE_UPLOAD_DIR/restored/<backupId>` để kiểm tra riêng. Giới hạn bản sao có thể khôi phục là 100 MiB. Có thể chạy `node scripts/check-data-ops-mongo.cjs` để kiểm thử luồng sao lưu và khôi phục trên dữ liệu thử.

## Lệnh kiểm tra và phát hành

| Lệnh | Mục đích |
| --- | --- |
| `npm run dev` | Chạy API bằng nodemon. |
| `npm start` | Chạy server bằng `node src/server.js`. |
| `npm run lint` | Kiểm tra mã nguồn bằng ESLint. |
| `npm test` | Chạy kiểm thử Jest và Supertest. |
| `npm run build` | Chạy lint và test. |
| `npm run format` | Định dạng code bằng Prettier. |

Khi phát hành trên Railway, dùng `npm start`, đặt `NODE_ENV=production` và cấu hình MongoDB, JWT secret, `CORS_ORIGIN` và `FRONTEND_URL` trong Variables. Với Frontend Vercel, dùng origin `https://navilearn.vercel.app` cho hai biến URL của backend. Kiểm tra `/api/v1/health` sau khi phát hành.

Nhóm chia commit theo chức năng và mở PR vào `development`. Nhánh `main` dùng để phát hành. CI chạy lint, test, build và quét secret. Giữ `.env`, khóa bí mật và dữ liệu cá nhân ngoài Git, chỉ lưu [.env.example](.env.example) với giá trị mẫu. [GitHub Actions](.github/workflows/ci.yml)
