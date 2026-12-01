# Bean Board · demo hai lập trình viên với GTV

Một thực đơn quán cà phê nhỏ, không cần cài thư viện. Bản đầu có bốn món; hai việc thêm bộ lọc và nút yêu thích. Hai bản vá là lời giải có thể lặp lại để trình diễn; agent cũng có thể tự làm theo yêu cầu thay vì áp dụng bản vá.

## Chuẩn bị một lần

Cần Git, Node.js ≥ 20, Python 3, hai máy có Claude Code hoặc Codex và cùng truy cập server GTV. Project [Bean Board](https://gtv.tenantry.site/p/bean-board) dùng nhánh chính `demo/bean-board`. Người quản lý thêm hai người demo với quyền Developer. Mốc ban đầu được giữ ở tag `bean-board-start-v1`, còn nhánh `demo/bean-board-finished` chứa kết quả đã ghép để đối chiếu.

Mỗi người, trên máy của mình:

```bash
git clone https://github.com/hienduc14/realworld-gtv-bench.git
cd realworld-gtv-bench
git switch --track origin/demo/bean-board
npx guide-the-vibe
gtv login                 # nhập URL server chung và duyệt máy trên trình duyệt
gtv on                    # chọn agent sẽ dùng
gtv status
python3 -m http.server 8000 --directory app
```

Mở `http://localhost:8000`: có bốn món và chưa có nút lọc hay yêu thích. Dừng server bằng Ctrl+C. Nếu remote không được nhận diện, chạy `gtv link <project-id>` rồi `gtv on`. Mở phiên agent mới trong repo; Claude Code cần duyệt MCP, còn Codex cần trust repo và duyệt hook bằng `/hooks`. Xem `gtv doctor` nếu kết nối không hoạt động. Không commit các file cấu hình máy do `gtv on` tạo.

## Làm việc đồng thời

Hai người bắt đầu từ cùng commit của `demo/bean-board`, mỗi người dùng một nhánh riêng. Trên dashboard **Việc**, giao hai việc có sẵn cho hai người. Bảo mỗi agent nhận đúng thẻ được giao. Giữ cả hai phiên hoạt động cùng lúc để quan sát trạng thái. GTV hỗ trợ phối hợp, không thay Git và không bảo đảm sẽ có cảnh báo xung đột khi hai việc độc lập.

**Người A — Lọc món theo loại**

```bash
git switch -c demo/filter origin/demo/bean-board
```

Giao agent: “Nhận việc **Lọc món theo loại** qua GTV. Thêm nút Tất cả, Cà phê, Trà, Khác; chọn loại chỉ hiển thị món tương ứng, Tất cả khôi phục bốn món. Chỉ sửa `app/filter.js` và thêm kiểm thử.” Agent cần đăng ký phạm vi trước khi sửa và báo hoàn thành qua GTV. Để có đúng lời giải có sẵn, yêu cầu agent áp dụng `git apply patches/filter.patch` sau khi đăng ký, rồi chạy `npm test`.

**Người B — Đánh dấu món yêu thích**

```bash
git switch -c demo/favorites origin/demo/bean-board
```

Giao agent: “Nhận việc **Đánh dấu món yêu thích** qua GTV. Thêm nút tim cho từng món; bấm để bật/tắt, lưu lựa chọn qua lần tải lại trang, có nhãn truy cập và trạng thái nút. Chỉ sửa `app/favorites.js` và thêm kiểm thử.” Agent đăng ký phạm vi trước khi sửa và báo hoàn thành qua GTV. Với lời giải có sẵn, yêu cầu áp dụng `git apply patches/favorites.patch` sau khi đăng ký, rồi chạy `npm test`.

Quan sát bảng **Việc** và `gtv status` của từng người. Các snapshot/cảnh báo phụ thuộc kết nối và cấu hình server; nếu chưa thấy cập nhật, kiểm tra `gtv doctor`. Hai bản vá chỉ sửa module riêng và tạo file test riêng, nên không cố tình tạo xung đột.

Mỗi người kiểm tra `git status`, chỉ commit các file của việc mình, rồi đẩy nhánh lên remote (cần quyền ghi):

```bash
git add app/filter.js test/filter.test.js    # A; B dùng app/favorites.js test/favorites.test.js
git commit -m "Add menu filter"               # B dùng thông điệp phù hợp
git push -u origin HEAD
```

## Ghép và nghiệm thu

Một người tạo nhánh tích hợp từ baseline, lấy cả hai nhánh và ghép:

```bash
git fetch origin
git switch -c demo/integration origin/demo/bean-board
git merge --no-edit origin/demo/filter
git merge --no-edit origin/demo/favorites
npm test
python3 -m http.server 8000 --directory app
```

Trong trình duyệt kiểm tra: chọn Trà còn hai món, Cà phê còn một, Khác còn một, Tất cả trở lại bốn; bấm tim một món, tải lại trang vẫn thấy tim được chọn; bấm lại bỏ chọn. Lọc qua lại vẫn giữ trạng thái tim. `npm test` phải chạy thành công cả hai test. Nếu dùng lời giải agent tự viết, kiểm tra kết quả tương tự và xử lý xung đột nếu có. Sau khi nghiệm thu, mở PR từ nhánh tích hợp vào **demo/bean-board** và merge theo kiểu merge commit, hoặc chạy `git push origin HEAD:demo/bean-board` nếu được phép. Để cả hai daemon hoạt động cho đến khi snapshot mới lên và Operator đồng bộ nhánh này. Xác nhận cả hai thẻ sang **Xong**. Trước khi merge, việc agent đã báo xong nằm ở **Chờ merge**. Tag ban đầu vẫn cho phép xem lại bản trước khi sửa.
