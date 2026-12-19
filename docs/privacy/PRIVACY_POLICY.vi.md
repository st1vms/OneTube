# Chính sách quyền riêng tư Picalu

**Ngày có hiệu lực:** 18 tháng 12 năm 2026  
**Cập nhật lần cuối:** 18 tháng 12 năm 2026  
**Nhà xuất bản và đơn vị kiểm soát dữ liệu:** Stefano Raneri (thành lập tại Ý)  
**Liên hệ:** stefano.maria.salvatore@gmail.com  

## 1. Tóm tắt

Chính sách này giải thích cách Picalu—bao gồm cả tiện ích mở rộng trình duyệt Picalu và trang web Picalu tại https://picalu.app ("Trang web")—xử lý thông tin.

Picalu là một tiện ích mở rộng cho các trình duyệt dựa trên Chromium (Manifest V3) giúp lọc, làm nổi bật, khử trùng lặp và giám sát nội dung YouTube theo các quy tắc bạn đặt ra. Tiện ích không xử lý bất kỳ trang YouTube nào cho đến khi bạn chấp nhận thông báo chạy lần đầu bằng cách chọn "Đồng ý và tiếp tục". Việc khớp từ khóa và phân tích AI chạy trên thiết bị của bạn. Chúng tôi không vận hành máy chủ cho tiện ích mở rộng, và cả tiện ích mở rộng lẫn Trang web đều không chứa mã phân tích, đo từ xa hay quảng cáo. Chúng tôi không bao giờ nhận được quy tắc của bạn, lịch sử hoạt động của bạn hoặc nội dung YouTube mà Picalu phân tích, và chúng tôi không bán hay chia sẻ thông tin đó.

Để hoạt động, tiện ích mở rộng kết nối tới hai dịch vụ bên ngoài: YouTube, để lấy thông tin về các video bạn xem, và Hugging Face, chỉ khi bạn chọn tải xuống một gói mô hình AI Thông minh. Mục 6 giải thích những gì mỗi dịch vụ nhận được. Trang web là một trang tĩnh được lưu trữ trên GitHub Pages không có cookie hay theo dõi; Mục 10 giải thích điều gì xảy ra khi bạn truy cập trang web.

## 2. Ai chịu trách nhiệm về Chính sách này

Picalu và Trang web được phát hành bởi Stefano Raneri ("chúng tôi" hoặc "của chúng tôi"), thành lập tại Ý. Mọi câu hỏi về Chính sách này hoặc về thực tiễn dữ liệu của chúng tôi có thể gửi tới stefano.maria.salvatore@gmail.com.

Vì tiện ích mở rộng Picalu xử lý thông tin của bạn trên chính thiết bị của bạn, chúng tôi không thu thập hoặc nắm giữ thông tin đó. Theo Quy định chung về bảo vệ dữ liệu của EU ("GDPR"), chúng tôi chỉ đóng vai trò là đơn vị kiểm soát dữ liệu đối với dữ liệu cá nhân mà bạn gửi trực tiếp cho chúng tôi (Mục 9) và đối với việc cung cấp Trang web thông qua nhà cung cấp dịch vụ lưu trữ của chúng tôi (Mục 10).

## 3. Thông tin Picalu xử lý trên thiết bị của bạn

**3.1 Quy tắc và cài đặt của bạn.** Nhãn chủ đề, từ khóa, tên kênh, ngưỡng khớp, các bề mặt và nguồn YouTube mà mỗi quy tắc sử dụng, màu phát sáng nổi bật, công tắc quy tắc tích hợp (như "Ẩn video/Shorts được tài trợ" và "Ẩn nội dung NSFW"), tùy chọn AI Thông minh và phần cứng, cài đặt mạng (chế độ Lưu lượng thấp và Chỉ dữ liệu trang), tùy chọn giao diện (bao gồm giao diện Sáng/Tối và tùy chọn ngôn ngữ giao diện), và bản ghi xác nhận bạn đã chấp nhận thông báo chạy lần đầu vào thời điểm nào.

**3.2 Nội dung trang YouTube và thông tin video.** Khi bạn duyệt www.youtube.com, Picalu đọc các trang YouTube bạn mở, bao gồm dữ liệu mà các trang đó nhận từ YouTube, để nhận diện các video và Shorts hiển thị. Đối với các video đó, tiện ích xử lý ID video, tiêu đề, tên và liên kết kênh, mô tả, thẻ, danh mục, thông tin có cấu trúc (như trò chơi, chương trình, địa điểm và chương), phụ đề và bản chép lời, nhãn giới hạn độ tuổi và nội dung được tài trợ, cùng hình thu nhỏ.

**3.3 Khung hình video.** Khi một quy tắc được đặt để tạm dừng và làm mờ video khớp trong khi phát và tính năng khớp hình ảnh đang hoạt động, Picalu lấy mẫu các khung hình thu nhỏ từ video đang phát trên trang xem YouTube ở tốc độ thấp (mặc định 0,5 khung hình mỗi giây, có thể điều chỉnh trong Chế độ nâng cao). Khung hình được phân tích trong bộ nhớ và không bao giờ được lưu lại.

**3.4 Nội dung bạn cung cấp để thử nghiệm.** Trong Hộp thử quy tắc trực tiếp (Chế độ nâng cao), bạn có thể dán liên kết YouTube, nhập tiêu đề hoặc đoạn phụ đề, hoặc chọn một tệp hình ảnh từ máy tính để thử nghiệm quy tắc của mình. Picalu lấy thông tin công khai của video được liên kết từ YouTube và phân tích mọi thứ trên thiết bị của bạn. Hình ảnh bạn chọn không được tải lên bất cứ đâu.

**3.5 Thông tin Picalu suy xuất.** Picalu tạo các biểu diễn dạng số ("vector nhúng") của văn bản video, hình thu nhỏ, phụ đề, kênh và quy tắc của bạn, cùng với điểm số và kết quả khớp, để quyết định ẩn, làm nổi bật hay tạm dừng.

**3.6 Lịch sử hoạt động và nhật ký chẩn đoán.** Mỗi khi Picalu ẩn, làm nổi bật hoặc tạm dừng một video, tiện ích ghi lại một mục lịch sử Hoạt động cục bộ gồm ID video, tiêu đề, tên kênh, quy tắc liên quan, đoạn trích khớp và điểm số để bạn xem lý do hành động. Picalu cũng lưu nhật ký chẩn đoán kỹ thuật để bạn xem trong Chế độ nâng cao. Việc ghi nhật ký chẩn đoán mặc định bật và có thể tắt trong Bảng điều khiển > Hoạt động & Chẩn đoán. Picalu được thiết kế sao cho cookie, tiêu đề xác thực, khóa API, URL phụ đề có chữ ký, truy vấn tìm kiếm và các tham số URL khác, hình ảnh hoặc khung hình thô, vector nhúng và toàn bộ mô tả hay bản chép lời không bị ghi vào bất kỳ nhật ký nào trong hai loại trên.

## 4. Cách Picalu sử dụng thông tin này

Picalu chỉ sử dụng thông tin mô tả ở trên để cung cấp các tính năng bạn thấy trong tiện ích mở rộng: đối chiếu video với quy tắc của bạn; ẩn, che phủ, làm nổi bật, khử trùng lặp hoặc tạm dừng video; hiển thị lý do một video khớp; hiển thị thống kê trang; và hỗ trợ bạn khắc phục sự cố. Thông tin không được dùng cho quảng cáo, lập hồ sơ hay bất kỳ mục đích nào không liên quan đến các tính năng này.

## 5. Nơi lưu trữ thông tin và thời gian lưu trữ

Mọi thứ Picalu lưu giữ đều được lưu trong hồ sơ trình duyệt trên thiết bị của bạn:

- chrome.storage.local: quy tắc, cài đặt, các bộ đếm tích lũy của bạn và—chỉ đối với các quy tắc Ẩn mà bạn chủ động bật "Nhớ video đã hiện lại"—các ID video YouTube bạn đã hiện thủ công cho quy tắc đó (giới hạn theo từng quy tắc và xóa ngay khi tắt cài đặt hoặc xóa quy tắc).
- IndexedDB: vector nhúng đã lưu đệm cho các video bạn đã gặp (lưu cùng mỗi ID video tối đa theo giới hạn bạn đặt, mặc định 5.000 video), quy tắc, kênh và các vector neo khởi động AI tích hợp sẵn (giữ cục bộ để nạp lại nhanh); lịch sử Hoạt động (tối đa theo giới hạn bạn đặt, mặc định 1.000 mục); nhật ký chẩn đoán (mặc định tối đa 4.000 mục); và dữ liệu tiến trình tạm thời khi tải xuống một gói mô hình.
- Cache Storage: các tệp mô hình AI đã tải xuống.
- localStorage: trạng thái giao diện nhỏ, chẳng hạn như tùy chọn giao diện Sáng/Tối (`ytai_ui_theme`), tùy chọn ngôn ngữ giao diện (`ytai_ui_lang`) và trạng thái bảng Hướng dẫn có đang thu gọn hay không.

Thông tin lấy từ YouTube cũng được giữ ngắn hạn trong bộ nhớ khi Picalu đang chạy. Khung hình và hình ảnh chỉ được xử lý trong bộ nhớ. Thông tin đã lưu vẫn tồn tại cho đến khi bị thay thế theo các giới hạn này, do bạn xóa, hoặc khi bạn gỡ cài đặt Picalu; trình duyệt sẽ xóa bộ nhớ của tiện ích khi bạn gỡ cài đặt. Vì bộ nhớ đệm vector nhúng và lịch sử Hoạt động liệt kê các video đã xuất hiện trên trang YouTube của bạn, chúng phản ánh một phần hoạt động duyệt YouTube của bạn.

## 6. Kết nối mạng

**6.1 YouTube.** Để đánh giá các video xuất hiện trên trang YouTube của bạn và các video bạn thử trong Hộp thử quy tắc trực tiếp, Picalu gửi các yêu cầu riêng tới youtube.com và i.ytimg.com, từ tiến trình nền của tiện ích và từ bên trong trang YouTube, để lấy thông tin video công khai, phụ đề hoặc bản chép lời và hình thu nhỏ. Các yêu cầu này xác định các video liên quan. Theo mặc định, chúng được gửi không kèm cookie YouTube của bạn. Picalu chỉ thử lại kèm cookie YouTube của trình duyệt khi YouTube từ chối yêu cầu không cookie đối với phụ đề hoặc bản chép lời của video bạn đang xem, hoặc đối với lượt tra cứu Hộp thử quy tắc trực tiếp do bạn khởi chạy; YouTube có thể liên kết các lần thử lại đó với tài khoản YouTube hoặc Google của bạn giống như các yêu cầu do chính trang YouTube thực hiện. Yêu cầu hình thu nhỏ luôn được gửi không kèm cookie. Picalu điều tiết tốc độ yêu cầu và tự lùi lại khi YouTube báo hiệu giới hạn tốc độ. Để YouTube chấp nhận các yêu cầu gửi từ tiến trình nền, Picalu áp dụng một quy tắc mạng trình duyệt đặt địa chỉ của YouTube làm Origin và Referer cho chúng. Quy tắc này chỉ áp dụng cho bốn địa chỉ YouTube mà Picalu dùng để lấy thông tin video, phụ đề và bản chép lời; chỉ áp dụng cho các yêu cầu do chính tiện ích khởi tạo; không thay đổi bất kỳ yêu cầu nào do các thẻ YouTube của bạn thực hiện; và bị gỡ bỏ khi Picalu tạm dừng, trước khi bạn chấp nhận thông báo chạy lần đầu và ở chế độ Chỉ dữ liệu trang. Chính sách quyền riêng tư của Google chi phối cách YouTube xử lý các yêu cầu này.

**6.2 Chế độ Lưu lượng thấp và Chỉ dữ liệu trang.** Chế độ Lưu lượng thấp, mặc định bật, áp dụng nhịp độ chặt hơn và giới hạn mỗi trang, quét một ảnh bìa thu nhỏ mỗi video thay vì bốn khung hình, và bỏ qua các tra cứu thông tin thứ cấp cho thẻ bảng tin. Chế độ Chỉ dữ liệu trang, mặc định tắt, dừng các yêu cầu nền tới youtube.com để lấy thông tin video và phụ đề, đồng thời gỡ bỏ quy tắc mạng mô tả ở Mục 6.1, để Picalu dựa vào thông tin đã nạp sẵn trong trang YouTube. Ở chế độ Chỉ dữ liệu trang, Picalu vẫn có thể tải hình thu nhỏ từ i.ytimg.com, yêu cầu phụ đề cho video bạn đang xem từ bên trong trang YouTube và thực hiện các tra cứu Hộp thử quy tắc trực tiếp do bạn khởi chạy. Bạn có thể thay đổi cả hai chế độ trong Bảng điều khiển > AI Thông minh.

**6.3 Hugging Face (phiên bản Chrome Web Store, chỉ khi bạn chọn).** Nếu bạn nhấp để tải xuống một gói mô hình AI Thông minh (EmbeddingGemma-300M và/hoặc SigLIP 2 Base), Picalu sẽ tải các tệp mô hình công khai trực tiếp từ Hugging Face (huggingface.co và các tên miền phụ của huggingface.co và hf.co). Giống như mọi trang web khác, Hugging Face nhận địa chỉ IP và thông tin yêu cầu trình duyệt tiêu chuẩn của bạn. Dịch vụ này không nhận quy tắc, thông tin YouTube hay hoạt động của bạn. Chính sách quyền riêng tư riêng của Hugging Face chi phối thông tin đó. Sau khi tải xuống, AI Thông minh chạy trên thiết bị của bạn. Các phiên bản Picalu được dựng kèm sẵn mô hình (bản dựng "tích hợp") không kết nối tới Hugging Face.

**6.4 Không có kết nối nào khác.** Picalu không kết nối tới bất kỳ máy chủ nào do chúng tôi vận hành và không sử dụng các dịch vụ phân tích, đo từ xa, báo lỗi hay quảng cáo. Mọi yêu cầu mạng của tiện ích đều sử dụng HTTPS.

## 7. Chia sẻ thông tin

Chúng tôi không bán, cho thuê hoặc chia sẻ thông tin của bạn, và Picalu không chuyển thông tin đó cho bất kỳ ai ngoài các yêu cầu tới YouTube và Hugging Face được mô tả ở Mục 6. Thông tin chỉ rời khỏi thiết bị của bạn nếu bạn xuất ra và chọn chia sẻ.

## 8. Dữ liệu xuất do bạn tạo

Bạn có thể xuất quy tắc của mình thành tệp JSON (Bảng điều khiển > Chủ đề của tôi) và, trong Chế độ nâng cao, xuất hoặc sao chép báo cáo chẩn đoán (Bảng điều khiển > Hoạt động & Chẩn đoán). Tệp chỉ được tạo khi bạn nhấp Xuất hoặc Sao chép, và không có gì được gửi đi đâu một cách tự động.

Báo cáo chẩn đoán chứa thông tin kỹ thuật, bao gồm phiên bản và bản dựng Picalu, chi tiết trình duyệt và hệ điều hành, khả năng bộ xử lý, bộ nhớ và đồ họa, trạng thái mô hình AI và bộ nhớ đệm, cài đặt, thời gian, điểm số và thông báo lỗi. Theo mặc định, ID video, tiêu đề, tên và handle kênh, đoạn trích khớp, cùng tên và từ khóa quy tắc của bạn được thay thế bằng bút danh một chiều tạo riêng cho lần xuất đó (như vid_*, chan_*, rule_* và kw_*). Nếu bạn tích "Bao gồm dữ liệu nhạy cảm", báo cáo sẽ bao gồm các chi tiết đó ở dạng chưa ẩn danh; tùy chọn này mặc định tắt và tự đặt lại khi bạn rời trang. Vui lòng xem lại mọi báo cáo trước khi chia sẻ, và không đăng các báo cáo chưa ẩn danh ở những nơi công khai như mục sự cố công khai trên GitHub.

## 9. Thông tin bạn gửi trực tiếp cho chúng tôi

Nếu bạn liên hệ với chúng tôi qua email, báo cáo sự cố trên GitHub hoặc liên lạc qua cộng đồng Discord của chúng tôi, chúng tôi sẽ nhận được thông tin bạn chọn gửi, chẳng hạn như địa chỉ email, tên người dùng GitHub hoặc Discord, nội dung tin nhắn và bất kỳ báo cáo chẩn đoán hay tệp nào bạn đính kèm. Việc cung cấp thông tin này là tự nguyện, mặc dù thông tin liên hệ và nội dung tin nhắn là cần thiết để chúng tôi phản hồi hoặc kiểm tra yêu cầu của bạn.

Chúng tôi chỉ sử dụng thông tin này để phản hồi bạn, điều tra và khắc phục sự cố bạn báo cáo và cải thiện độ tin cậy của Picalu. Cơ sở pháp lý của chúng tôi theo GDPR là lợi ích hợp pháp trong việc hỗ trợ Picalu và trả lời yêu cầu của bạn, hoặc thực hiện các bước theo yêu cầu của bạn trước khi giao kết hoặc thực hiện hợp đồng (Điều 6(1)(f) và Điều 6(1)(b) GDPR). Chúng tôi chỉ đọc báo cáo chẩn đoán khi bạn gửi cho chúng tôi vì mục đích này, và chúng tôi không sử dụng dữ liệu cá nhân bạn gửi cho việc ra quyết định tự động hoặc lập hồ sơ theo nghĩa của Điều 22 GDPR.

Các email hỗ trợ gửi tới stefano.maria.salvatore@gmail.com được xử lý thông qua dịch vụ Gmail của Google LLC, đóng vai trò là nhà cung cấp dịch vụ lưu trữ email của chúng tôi. Chúng tôi chỉ lưu giữ thư từ email trực tiếp trong thời gian cần thiết để xử lý yêu cầu của bạn và các trao đổi tiếp theo—thông thường xóa các email hỗ trợ đã giải quyết trong vòng 12 tháng—trừ khi cần thời gian dài hơn để thiết lập, thực hiện hoặc bảo vệ các khiếu nại pháp lý.

Nội dung bạn đăng trên các mục sự cố GitHub công khai hoặc trên các kênh Discord cộng đồng có thể hiển thị với người dùng khác và cũng chịu sự điều chỉnh của Tuyên bố quyền riêng tư chung của GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) hoặc Chính sách quyền riêng tư của Discord (https://discord.com/privacy), tùy từng trường hợp. Vui lòng không đăng báo cáo chẩn đoán chưa ẩn danh hoặc thông tin riêng tư lên các mục sự cố GitHub công khai hoặc các kênh Discord cộng đồng.

## 10. Trang web Picalu (picalu.app)

**10.1 Lưu trữ và nhật ký máy chủ.** Trang web tại https://picalu.app là một trang tĩnh được lưu trữ trực tiếp trên GitHub Pages, một dịch vụ lưu trữ do GitHub, Inc. (Hoa Kỳ) vận hành, không có CDN hay proxy riêng do chúng tôi vận hành. Khi bạn truy cập Trang web, trình duyệt của bạn kết nối trực tiếp tới GitHub Pages, nơi tiếp nhận và có thể tạm thời ghi nhật ký địa chỉ IP cùng siêu dữ liệu yêu cầu HTTP tiêu chuẩn (như đường dẫn được yêu cầu, ngày giờ, URL giới thiệu và tác nhân người dùng của trình duyệt) nhằm cung cấp trang, ngăn chặn lạm dụng và duy trì bảo mật cũng như độ tin cậy của dịch vụ lưu trữ. Chúng tôi không nhận và không có quyền truy cập vào các nhật ký máy chủ đó. Việc cung cấp Trang web thông qua GitHub Pages dựa trên lợi ích hợp pháp của chúng tôi trong việc cung cấp tài liệu dự án và liên kết tải xuống một cách an toàn và đáng tin cậy (Điều 6(1)(f) GDPR). Cách GitHub xử lý nhật ký lưu trữ được mô tả chi tiết hơn trong Tuyên bố quyền riêng tư chung của GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Không có cookie, trình theo dõi hoặc tài nguyên bên thứ ba.** Trang web không đặt cookie và không sử dụng công cụ phân tích, đo từ xa, tập lệnh quảng cáo, pixel theo dõi, nội dung nhúng bên ngoài hay CDN phông chữ/tài nguyên từ xa. Trình mô phỏng tương tác trên Trang web chạy hoàn toàn trong trình duyệt của bạn bằng dữ liệu mẫu tích hợp sẵn và không gửi bất kỳ thông tin nào đi đâu.

**10.3 Tùy chọn giao diện và ngôn ngữ cục bộ.** Nếu bạn chuyển đổi giữa chế độ Tối và Sáng hoặc chọn ngôn ngữ hiển thị trên Trang web, lựa chọn của bạn được lưu trong `localStorage` của trình duyệt dưới các khóa `picalu_site_theme` và `picalu_site_lang` để trang nhớ giao diện và ngôn ngữ ưa thích giữa các lần truy cập (việc đóng gợi ý ngôn ngữ một lần chỉ được lưu trong `sessionStorage` cho thẻ hiện tại). Bộ nhớ này thuần túy phục vụ chức năng, không bao giờ rời khỏi thiết bị của bạn, không dùng để theo dõi và có thể xóa bất cứ lúc nào trong phần cài đặt dữ liệu trang web của trình duyệt.

**10.4 Liên kết bên ngoài.** Trang web liên kết tới các dịch vụ bên ngoài như GitHub, Discord, Chrome Web Store và các điều khoản Gemma của Google. Khi bạn nhấp vào liên kết bên ngoài, chính sách quyền riêng tư của dịch vụ bên thứ ba đó sẽ chi phối lượt truy cập của bạn.

## 11. Chuyển dữ liệu quốc tế

GitHub, Inc. (đơn vị vận hành GitHub Pages và GitHub Issues), Google LLC (đơn vị vận hành Gmail) và Discord Inc. (nếu bạn liên hệ với chúng tôi qua Discord) có trụ sở tại Hoa Kỳ. Do đó, khi bạn truy cập Trang web hoặc gửi yêu cầu cho chúng tôi qua các kênh đó như mô tả tại Mục 9 và 10, dữ liệu cá nhân có thể được chuyển tới và xử lý tại các quốc gia bên ngoài Khu vực Kinh tế Châu Âu ("EEA") và Vương quốc Anh.

Các nhà cung cấp dịch vụ đó dựa trên các biện pháp bảo vệ chuyển dữ liệu được công nhận theo Chương V của GDPR, bao gồm chứng nhận theo Khung bảo mật dữ liệu EU–Hoa Kỳ (và Phần mở rộng cho Vương quốc Anh, nếu áp dụng) và/hoặc Các điều khoản hợp đồng tiêu chuẩn của Ủy ban Châu Âu. Thông tin chi tiết hơn có sẵn trong tài liệu quyền riêng tư của từng nhà cung cấp:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (tải xuống mô hình AI Thông minh tùy chọn trong tiện ích): https://huggingface.co/privacy

## 12. Chính sách Dữ liệu Người dùng của Chrome Web Store

Việc sử dụng thông tin nhận được từ các API của Google sẽ tuân thủ Chính sách Dữ liệu Người dùng của Chrome Web Store, bao gồm các yêu cầu về Sử dụng Hạn chế (Limited Use). Cụ thể:

- Picalu chỉ sử dụng dữ liệu để cung cấp và cải thiện mục đích duy nhất của mình: lọc và làm nổi bật nội dung YouTube theo các quy tắc bạn đặt ra.
- Dữ liệu không được chuyển cho bên thứ ba, ngoại trừ các yêu cầu tới YouTube và Hugging Face cần thiết cho mục đích đó (Mục 6).
- Dữ liệu không bao giờ được bán; không bao giờ được sử dụng hoặc chuyển giao cho quảng cáo cá nhân hóa; không bao giờ được chuyển cho các nền tảng quảng cáo, nhà môi giới dữ liệu hoặc đơn vị bán lại thông tin khác; và không bao giờ được sử dụng để đánh giá mức độ tín nhiệm hay cho mục đích cho vay.
- Chúng tôi không đọc dữ liệu của bạn, ngoại trừ báo cáo chẩn đoán hoặc thông tin khác mà bạn chọn gửi cho chúng tôi để được hỗ trợ (Mục 9).

## 13. Lựa chọn của bạn

- Tắt Picalu bất cứ lúc nào bằng công tắc chính.
- Sử dụng chế độ Lưu lượng thấp (mặc định bật) hoặc chế độ Chỉ dữ liệu trang để giảm hoặc dừng các yêu cầu nền của Picalu tới YouTube (Bảng điều khiển > AI Thông minh).
- Đối với mỗi quy tắc, chọn các bề mặt và nguồn YouTube mà quy tắc sử dụng (tiêu đề và kênh, danh mục, mô tả và thẻ, hình thu nhỏ và khung hình video, phụ đề và bản chép lời) cũng như việc có tạm dừng video khi đang phát hay không.
- Tắt hiểu ngữ nghĩa AI Thông minh và chỉ dùng khớp từ khóa, hoặc không bao giờ tải gói mô hình nào.
- Tắt ghi nhật ký chẩn đoán và xóa lịch sử Hoạt động cũng như nhật ký chẩn đoán (Bảng điều khiển > Hoạt động & Chẩn đoán).
- Xóa vector nhúng đã lưu đệm hoặc xóa các tệp mô hình đã tải xuống (Bảng điều khiển > AI Thông minh, Chế độ nâng cao).
- Xóa từng quy tắc riêng lẻ hoặc toàn bộ quy tắc (Bảng điều khiển > Chủ đề của tôi).
- Xóa tùy chọn giao diện và ngôn ngữ cục bộ của Trang web (`picalu_site_theme` và `picalu_site_lang`) bất cứ lúc nào thông qua cài đặt dữ liệu trang web của trình duyệt.
- Gỡ cài đặt Picalu để xóa mọi thứ tiện ích đã lưu trữ.

## 14. Quyền của bạn

Thông tin do tiện ích mở rộng lưu trên thiết bị của bạn nằm dưới sự kiểm soát của bạn và có thể được xem, xuất hoặc xóa bằng các tùy chọn trong Mục 13; chúng tôi không thể truy cập hoặc xóa thay bạn vì chúng tôi không nắm giữ thông tin đó. Đối với dữ liệu cá nhân được xử lý liên quan đến Mục 9 và 10, tùy thuộc vào nơi bạn sinh sống (bao gồm tại EU, EEA và Vương quốc Anh), bạn có thể có quyền truy cập, chỉnh sửa, xóa hoặc hạn chế việc chúng tôi sử dụng dữ liệu đó, quyền phản đối dựa trên các lý do liên quan đến hoàn cảnh cụ thể của bạn đối với việc xử lý dựa trên lợi ích hợp pháp (Điều 21 GDPR) và quyền nhận dữ liệu bạn đã cung cấp ở định dạng có thể chuyển giao. Vì chúng tôi không nhận và không có quyền truy cập vào nhật ký máy chủ GitHub Pages (Mục 10.1), các yêu cầu liên quan đến nhật ký lưu trữ đó cần được gửi trực tiếp tới GitHub theo Tuyên bố quyền riêng tư chung của họ.

Để thực hiện các quyền của bạn đối với dữ liệu chúng tôi nắm giữ, hãy liên hệ với chúng tôi qua địa chỉ email nêu trên. Bạn cũng có quyền khiếu nại với cơ quan giám sát bảo vệ dữ liệu, chẳng hạn như Garante per la protezione dei dati personali của Ý (https://www.garanteprivacy.it) hoặc cơ quan nơi bạn thường trú, làm việc hoặc nơi xảy ra hành vi bị cho là vi phạm.

## 15. Bảo mật

Thông tin được Picalu lưu trữ được bảo vệ bởi hồ sơ trình duyệt và thiết bị của bạn. Bất kỳ ai có quyền truy cập vào hồ sơ trình duyệt của bạn đều có thể xem quy tắc và lịch sử Hoạt động của bạn, vì vậy hãy bảo vệ thiết bị và hồ sơ của bạn cho phù hợp. Trang web được phục vụ qua HTTPS và mọi yêu cầu mạng do tiện ích mở rộng thực hiện đều sử dụng HTTPS.

## 16. Trẻ em

Picalu là công cụ dành cho đối tượng phổ thông và không hướng tới trẻ em. Chúng tôi không cố ý tiếp nhận thông tin cá nhân từ trẻ em; nếu bạn tin rằng một trẻ em đã gửi cho chúng tôi thông tin cá nhân, hãy liên hệ với chúng tôi và chúng tôi sẽ xóa thông tin đó. Việc sử dụng chính YouTube vẫn tuân thủ các yêu cầu về độ tuổi của YouTube.

## 17. Thay đổi đối với Chính sách này

Nếu chúng tôi thay đổi cách Picalu hoặc Trang web xử lý thông tin, ví dụ bằng cách thêm tính năng trả phí tùy chọn, quảng cáo hoặc bất kỳ kết nối mạng mới nào, chúng tôi sẽ cập nhật Chính sách này cùng ngày "Cập nhật lần cuối" và mô tả thay đổi một cách nổi bật trong Picalu trước khi có hiệu lực, đồng thời xin sự đồng ý của bạn khi pháp luật hoặc chính sách Chrome Web Store yêu cầu. Phiên bản hiện hành được công bố trong kho lưu trữ Picalu (github.com/st1vms/Picalu), trên Trang web (https://picalu.app/privacy.html) và được liên kết từ trang niêm yết trên Chrome Web Store.

## 18. Không liên kết

Picalu là tiện ích mở rộng độc lập và không liên kết với, được chứng thực bởi, hay tài trợ bởi Google LLC hoặc YouTube. YouTube là nhãn hiệu của Google LLC.
