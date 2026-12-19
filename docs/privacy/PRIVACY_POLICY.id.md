# Kebijakan Privasi Picalu

**Tanggal berlaku:** 18 Desember 2026  
**Terakhir diperbarui:** 18 Desember 2026  
**Penerbit dan pengendali:** Stefano Raneri (berdomisili di Italia)  
**Kontak:** stefano.maria.salvatore@gmail.com  

## 1. Ringkasan

Kebijakan ini menjelaskan cara Picalu—baik ekstensi browser Picalu maupun situs web Picalu di https://picalu.app ("Situs Web")—menangani informasi.

Picalu adalah ekstensi browser untuk browser berbasis Chromium (Manifest V3) yang memfilter, menyorot, menghapus duplikat, dan memantau konten YouTube sesuai aturan yang Anda tetapkan. Ekstensi ini tidak memproses halaman YouTube mana pun hingga Anda menyetujui pemberitahuan pertamanya dengan memilih "Setuju dan lanjutkan." Pencocokan kata kunci dan analisis AI berjalan di perangkat Anda. Kami tidak mengoperasikan server untuk ekstensi ini, dan baik ekstensi maupun Situs Web tidak berisi kode analitik, telemetri, atau iklan. Kami tidak pernah menerima aturan Anda, riwayat aktivitas Anda, atau konten YouTube yang dianalisis Picalu, dan kami tidak menjual atau membagikan informasi tersebut.

Untuk bekerja, ekstensi terhubung ke dua layanan luar: YouTube, untuk mengambil informasi tentang video yang Anda lihat, dan Hugging Face, hanya jika Anda memilih mengunduh paket model AI Cerdas. Bagian 6 menjelaskan apa yang diterima masing-masing layanan. Situs Web adalah situs statis yang dihosting di GitHub Pages tanpa cookie atau pelacakan; Bagian 10 menjelaskan apa yang terjadi saat Anda mengunjunginya.

## 2. Pihak yang Bertanggung Jawab atas Kebijakan Ini

Picalu dan Situs Web diterbitkan oleh Stefano Raneri ("kami"), berdomisili di Italia. Pertanyaan mengenai Kebijakan ini atau praktik data kami dapat dikirim ke stefano.maria.salvatore@gmail.com.

Karena ekstensi Picalu memproses informasi Anda di perangkat Anda sendiri, kami tidak mengumpulkan atau menyimpan informasi tersebut. Berdasarkan Peraturan Perlindungan Data Umum Uni Eropa ("GDPR"), kami bertindak sebagai pengendali data hanya untuk data pribadi yang Anda kirimkan langsung kepada kami (Bagian 9) dan untuk penyediaan Situs Web melalui penyedia hosting kami (Bagian 10).

## 3. Informasi yang Diproses Picalu di Perangkat Anda

**3.1 Aturan dan pengaturan Anda.** Label topik, kata kunci, nama channel, ambang batas kecocokan, permukaan dan sumber YouTube yang digunakan setiap aturan, warna sorotan, pengaturan aturan bawaan (seperti "Sembunyikan Video/Shorts Bersponsor" dan "Sembunyikan Konten NSFW"), preferensi AI Cerdas dan perangkat keras, pengaturan jaringan (mode Lalu Lintas Rendah dan Data Halaman Saja), preferensi antarmuka (termasuk tema Terang/Gelap dan preferensi bahasa antarmuka), serta catatan bahwa Anda menyetujui pemberitahuan pertama dan waktunya.

**3.2 Konten halaman YouTube dan informasi video.** Saat Anda menjelajahi www.youtube.com, Picalu membaca halaman YouTube yang Anda buka, termasuk data yang diterima halaman tersebut dari YouTube, untuk mengidentifikasi video dan Shorts yang ditampilkan. Untuk video tersebut, Picalu memproses ID video, judul, nama dan tautan channel, deskripsi, tag, kategori, informasi terstruktur (seperti game, acara, lokasi, dan bab), subtitel dan transkrip, label pembatasan usia dan konten bersponsor, serta thumbnail.

**3.3 Frame video.** Saat suatu aturan disetel untuk menjeda dan memburamkan video yang cocok selama pemutaran dan pencocokan visual aktif, Picalu mengambil sampel frame beresolusi kecil dari video yang sedang diputar di halaman tonton YouTube pada laju rendah (0,5 frame per detik secara bawaan, dapat disesuaikan di Mode lanjutan). Frame dianalisis di memori dan tidak pernah disimpan.

**3.4 Konten yang Anda berikan untuk pengujian.** Di Sandbox Aturan Langsung (Mode lanjutan), Anda dapat menempelkan tautan YouTube, memasukkan judul atau cuplikan subtitel, atau memilih file gambar dari komputer Anda untuk menguji aturan Anda. Picalu mengambil informasi publik video yang ditautkan dari YouTube dan menganalisis semuanya di perangkat Anda. Gambar yang Anda pilih tidak diunggah ke mana pun.

**3.5 Informasi yang diturunkan Picalu.** Picalu membuat representasi numerik ("embedding") dari teks video, thumbnail, subtitel, channel, dan aturan Anda, bersama dengan skor kecocokan dan hasilnya, untuk memutuskan apa yang perlu disembunyikan, disorot, atau dijeda.

**3.6 Riwayat aktivitas dan log diagnostik.** Setiap kali Picalu menyembunyikan, menyorot, atau menjeda video, ia mencatat entri riwayat Aktivitas lokal berisi ID video, judul, nama channel, aturan yang terlibat, cuplikan yang cocok, dan skornya, agar Anda dapat melihat alasan tindakannya. Picalu juga menyimpan log diagnostik teknis yang dapat Anda lihat di Mode lanjutan. Pencatatan diagnostik aktif secara bawaan dan dapat dimatikan di Dasbor > Aktivitas & Diagnostik. Picalu dirancang agar cookie, header autentikasi, kunci API, URL subtitel bertanda tangan, kueri pencarian dan parameter URL lainnya, gambar atau frame mentah, vektor embedding, serta deskripsi atau transkrip lengkap tidak ditulis ke salah satu log tersebut.

## 4. Cara Picalu Menggunakan Informasi Ini

Picalu menggunakan informasi yang dijelaskan di atas hanya untuk menyediakan fitur yang Anda lihat di ekstensi: mencocokkan video dengan aturan Anda; menyembunyikan, menutupi, menyorot, menghapus duplikat, atau menjedanya; menampilkan alasan kecocokan video; menampilkan statistik halaman; dan membantu Anda memecahkan masalah. Informasi ini tidak digunakan untuk iklan, pembuatan profil, atau tujuan apa pun yang tidak terkait dengan fitur-fitur tersebut.

## 5. Tempat Penyimpanan Informasi dan Jangka Waktunya

Semua yang disimpan Picalu berada di profil browser pada perangkat Anda:

- chrome.storage.local: aturan, pengaturan, hitungan kumulatif Anda, dan—hanya untuk aturan Sembunyikan yang secara eksplisit mengaktifkan "Ingat video yang ditampilkan"—ID video YouTube yang Anda tampilkan secara manual untuk aturan tersebut (dibatasi per aturan dan langsung dihapus saat pengaturan dimatikan atau aturan dihapus).
- IndexedDB: embedding yang di-cache untuk video yang Anda temui (disimpan bersama setiap ID video hingga batas yang Anda tetapkan, 5.000 video secara bawaan), aturan, channel, dan vektor jangkar awal AI bawaan (disimpan secara lokal agar muat ulang lebih cepat); riwayat Aktivitas (hingga batas yang Anda tetapkan, 1.000 entri secara bawaan); log diagnostik (hingga 4.000 entri secara bawaan); serta data progres sementara saat paket model sedang diunduh.
- Cache Storage: file model AI yang diunduh.
- localStorage: status antarmuka ringan, seperti preferensi tema Terang/Gelap (`ytai_ui_theme`), preferensi bahasa antarmuka (`ytai_ui_lang`), dan apakah panel Panduan diciutkan.

Informasi yang diambil dari YouTube juga disimpan sebentar di memori selama Picalu berjalan. Frame dan gambar hanya diproses di memori. Informasi yang tersimpan tetap ada sampai diganti berdasarkan batas di atas, Anda menghapusnya, atau Anda menghapus instalasi Picalu; browser Anda menghapus penyimpanan ekstensi saat Anda menghapus instalasinya. Karena cache embedding dan riwayat Aktivitas mencantumkan video yang muncul di halaman YouTube Anda, keduanya mencerminkan sebagian penjelajahan YouTube Anda.

## 6. Koneksi Jaringan

**6.1 YouTube.** Untuk mengevaluasi video yang muncul di halaman YouTube Anda dan video yang Anda uji di Sandbox Aturan Langsung, Picalu mengirim permintaannya sendiri ke youtube.com dan i.ytimg.com, dari proses latar belakang ekstensi maupun dari dalam halaman YouTube, untuk mengambil informasi video publik, subtitel atau transkrip, dan thumbnail. Permintaan ini mengidentifikasi video yang bersangkutan. Secara bawaan permintaan dikirim tanpa cookie YouTube Anda. Picalu mencoba ulang dengan cookie YouTube browser Anda hanya ketika YouTube menolak permintaan tanpa cookie untuk subtitel atau transkrip video yang sedang Anda tonton, atau untuk pencarian Sandbox Aturan Langsung yang Anda mulai; YouTube dapat mengaitkan percobaan ulang tersebut dengan akun YouTube atau Google Anda dengan cara yang sama seperti permintaan yang dibuat oleh halaman YouTube itu sendiri. Permintaan thumbnail selalu dikirim tanpa cookie. Picalu mengatur tempo permintaannya dan melambat otomatis saat YouTube menandakan batas laju. Agar YouTube menerima permintaan yang dikirim dari proses latar belakang, Picalu menerapkan aturan jaringan browser yang menetapkan alamat YouTube sebagai origin dan referrer permintaan tersebut. Aturan ini hanya mencakup empat alamat YouTube yang digunakan Picalu untuk informasi video, subtitel, dan transkrip; hanya berlaku untuk permintaan yang dimulai oleh ekstensi sendiri; tidak mengubah permintaan apa pun yang dibuat oleh tab YouTube Anda; dan dihapus saat Picalu dijeda, sebelum Anda menyetujui pemberitahuan pertama, dan dalam mode Data Halaman Saja. Kebijakan Privasi Google mengatur cara YouTube menangani permintaan ini.

**6.2 Mode Lalu Lintas Rendah dan Data Halaman Saja.** Mode Lalu Lintas Rendah, yang aktif secara bawaan, menerapkan pengatur laju dan batas per halaman yang lebih ketat, memindai satu thumbnail sampul per video alih-alih empat frame, serta melewati pencarian informasi sekunder untuk kartu beranda. Mode Data Halaman Saja, yang nonaktif secara bawaan, menghentikan permintaan latar belakang ke youtube.com untuk informasi video dan subtitel serta menghapus aturan jaringan yang dijelaskan pada Bagian 6.1, sehingga Picalu mengandalkan informasi yang sudah dimuat di halaman YouTube. Dalam mode Data Halaman Saja, Picalu masih dapat mengambil thumbnail dari i.ytimg.com, meminta subtitel untuk video yang sedang Anda tonton dari dalam halaman YouTube, dan menjalankan pencarian Sandbox Aturan Langsung yang Anda mulai. Anda dapat mengubah kedua mode di Dasbor > AI Cerdas.

**6.3 Hugging Face (versi Chrome Web Store, hanya jika Anda memilih).** Jika Anda mengeklik untuk mengunduh paket model AI Cerdas (EmbeddingGemma-300M dan/atau SigLIP 2 Base), Picalu mengunduh file model publik langsung dari Hugging Face (huggingface.co serta subdomain huggingface.co dan hf.co). Seperti situs web mana pun, Hugging Face menerima alamat IP dan informasi permintaan browser standar Anda. Hugging Face tidak menerima aturan Anda, informasi YouTube Anda, atau aktivitas Anda. Kebijakan privasi Hugging Face sendiri mengatur informasi tersebut. Setelah diunduh, AI Cerdas berjalan di perangkat Anda. Versi Picalu yang dibangun dengan model sudah disertakan ("versi bundel") tidak terhubung ke Hugging Face.

**6.4 Tidak ada koneksi lain.** Picalu tidak terhubung ke server mana pun yang kami operasikan dan tidak menggunakan layanan analitik, telemetri, pelaporan crash, atau iklan. Semua permintaan jaringannya menggunakan HTTPS.

## 7. Pembagian Informasi

Kami tidak menjual, menyewakan, atau membagikan informasi Anda, dan Picalu tidak mentransfernya kepada siapa pun selain permintaan ke YouTube dan Hugging Face yang dijelaskan di Bagian 6. Informasi meninggalkan perangkat Anda hanya jika Anda mengekspornya dan memilih untuk membagikannya.

## 8. Ekspor yang Anda Buat

Anda dapat mengekspor aturan Anda sebagai file JSON (Dasbor > Topik Saya) dan, dalam Mode lanjutan, mengekspor atau menyalin laporan diagnostik (Dasbor > Aktivitas & Diagnostik). File hanya dibuat saat Anda mengeklik Ekspor atau Salin, dan tidak ada yang dikirim ke mana pun secara otomatis.

Laporan diagnostik berisi informasi teknis, termasuk versi dan build Picalu, detail browser dan sistem operasi, kemampuan prosesor, memori, dan grafis, status model AI dan cache, pengaturan, waktu, skor, serta pesan kesalahan. Secara bawaan, ID video, judul, nama dan handle channel, cuplikan yang cocok, serta nama dan kata kunci aturan Anda diganti dengan pseudonim satu arah yang dihasilkan untuk ekspor tersebut (seperti vid_*, chan_*, rule_*, dan kw_*). Jika Anda mencentang "Sertakan data sensitif," laporan menyertakan detail tersebut tanpa penyamaran; opsi ini nonaktif secara bawaan dan disetel ulang saat Anda meninggalkan halaman. Harap tinjau setiap laporan sebelum membagikannya, dan jangan memposting laporan tanpa penyamaran di tempat publik seperti GitHub Issues publik.

## 9. Informasi yang Anda Kirimkan Langsung kepada Kami

Jika Anda menghubungi kami melalui email, melaporkan masalah di GitHub, atau menghubungi melalui komunitas Discord kami, kami menerima informasi yang Anda pilih untuk dikirim, seperti alamat email, nama pengguna GitHub atau Discord, pesan Anda, serta laporan diagnostik atau file apa pun yang Anda lampirkan. Penyediaan informasi ini bersifat sukarela, meskipun detail kontak dan isi pesan Anda diperlukan agar kami dapat membalas atau menyelidiki permintaan Anda.

Kami menggunakan informasi ini hanya untuk menanggapi Anda, menyelidiki dan memperbaiki masalah yang Anda laporkan, serta meningkatkan keandalan Picalu. Dasar hukum kami berdasarkan GDPR adalah kepentingan sah kami dalam mendukung Picalu dan menjawab pertanyaan Anda, atau mengambil langkah atas permintaan Anda sebelum membuat atau melaksanakan perjanjian (Pasal 6(1)(f) dan Pasal 6(1)(b) GDPR). Kami membaca laporan diagnostik hanya ketika Anda mengirimkannya kepada kami untuk tujuan ini, dan kami tidak menggunakan data pribadi yang Anda kirimkan untuk pengambilan keputusan otomatis atau pembuatan profil dalam arti Pasal 22 GDPR.

Email dukungan yang dikirim ke stefano.maria.salvatore@gmail.com diproses melalui layanan Gmail milik Google LLC, yang bertindak sebagai penyedia hosting email kami. Kami menyimpan korespondensi email langsung hanya selama diperlukan untuk menangani permintaan Anda dan tindak lanjutnya—biasanya menghapus email dukungan yang telah selesai dalam 12 bulan—kecuali jangka waktu lebih lama diperlukan untuk menetapkan, melaksanakan, atau membela tuntutan hukum.

Konten yang Anda posting di GitHub Issues publik atau di kanal komunitas Discord terlihat oleh pengguna lain dan juga diatur oleh Pernyataan Privasi Umum GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) atau Kebijakan Privasi Discord (https://discord.com/privacy), sebagaimana berlaku. Harap jangan memposting laporan diagnostik tanpa penyamaran atau informasi pribadi di GitHub Issues publik atau kanal komunitas Discord.

## 10. Situs Web Picalu (picalu.app)

**10.1 Hosting dan log server.** Situs Web di https://picalu.app adalah situs statis yang dihosting langsung di GitHub Pages, layanan hosting yang dioperasikan oleh GitHub, Inc. (Amerika Serikat), tanpa CDN atau proxy terpisah yang kami operasikan. Saat Anda mengunjungi Situs Web, browser Anda terhubung langsung ke GitHub Pages, yang menerima dan dapat mencatat sementara alamat IP serta metadata permintaan HTTP standar Anda (seperti jalur yang diminta, tanggal dan waktu, URL referrer, dan agen pengguna browser) untuk mengirimkan halaman, mencegah penyalahgunaan, serta menjaga keamanan dan keandalan layanan hosting. Kami tidak menerima atau memiliki akses ke log server tersebut. Penyediaan Situs Web melalui GitHub Pages didasarkan pada kepentingan sah kami dalam menyediakan dokumentasi proyek dan tautan unduhan secara aman dan andal (Pasal 6(1)(f) GDPR). Pemrosesan log hosting oleh GitHub dijelaskan lebih lanjut dalam Pernyataan Privasi Umum GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Tanpa cookie, pelacak, atau aset pihak ketiga.** Situs Web tidak menetapkan cookie dan tidak menggunakan analitik, telemetri, skrip iklan, piksel pelacak, sematan eksternal, atau CDN font/aset jarak jauh. Simulator interaktif di Situs Web berjalan sepenuhnya di browser Anda menggunakan data contoh bawaan dan tidak mengirim informasi apa pun ke mana pun.

**10.3 Preferensi tema dan bahasa lokal.** Jika Anda beralih antara mode Gelap dan Terang atau memilih bahasa tampilan di Situs Web, pilihan Anda disimpan di `localStorage` browser Anda di bawah kunci `picalu_site_theme` dan `picalu_site_lang` agar situs mengingat tampilan dan bahasa pilihan Anda antar-kunjungan (penutupan saran bahasa satu kali hanya disimpan di `sessionStorage` untuk tab Anda saat ini). Penyimpanan ini murni fungsional, tidak pernah meninggalkan perangkat Anda, tidak digunakan untuk pelacakan, dan dapat dihapus kapan saja di pengaturan data situs browser Anda.

**10.4 Tautan eksternal.** Situs Web menautkan ke layanan eksternal seperti GitHub, Discord, Chrome Web Store, dan ketentuan Gemma Google. Setelah Anda mengikuti tautan eksternal, kebijakan privasi layanan pihak ketiga tersebut mengatur kunjungan Anda.

## 11. Transfer Data Internasional

GitHub, Inc. (yang mengoperasikan GitHub Pages dan GitHub Issues), Google LLC (yang mengoperasikan Gmail), dan Discord Inc. (jika Anda menghubungi kami melalui Discord) berbasis di Amerika Serikat. Oleh karena itu, ketika Anda mengunjungi Situs Web atau mengirimkan pertanyaan kepada kami melalui saluran tersebut sebagaimana dijelaskan di Bagian 9 dan 10, data pribadi dapat ditransfer ke dan diproses di negara-negara di luar Wilayah Ekonomi Eropa ("EEA") dan Inggris Raya.

Penyedia layanan tersebut mengandalkan mekanisme perlindungan transfer yang diakui berdasarkan Bab V GDPR, termasuk sertifikasi di bawah Kerangka Kerja Privasi Data UE–AS (serta Perluasan Inggris Raya terkait, jika berlaku) dan/atau Klausul Kontraktual Standar Komisi Eropa. Rincian lebih lanjut tersedia dalam dokumentasi privasi masing-masing penyedia:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (unduhan model AI Cerdas opsional di ekstensi): https://huggingface.co/privacy

## 12. Kebijakan Data Pengguna Chrome Web Store

Penggunaan informasi yang diterima dari API Google akan mematuhi Kebijakan Data Pengguna Chrome Web Store, termasuk persyaratan Penggunaan Terbatas (Limited Use). Secara khusus:

- Picalu menggunakan data hanya untuk menyediakan dan meningkatkan tujuan tunggalnya: memfilter dan menyorot konten YouTube sesuai aturan yang Anda tetapkan.
- Data tidak ditransfer ke pihak ketiga, kecuali permintaan ke YouTube dan Hugging Face yang diperlukan untuk tujuan tersebut (Bagian 6).
- Data tidak pernah dijual; tidak pernah digunakan atau ditransfer untuk iklan yang dipersonalisasi; tidak pernah ditransfer ke platform periklanan, pialang data, atau penjual ulang informasi lainnya; dan tidak pernah digunakan untuk menentukan kelayakan kredit atau untuk tujuan pemberian pinjaman.
- Kami tidak membaca data Anda, kecuali laporan diagnostik atau informasi lain yang Anda pilih untuk dikirimkan kepada kami demi dukungan (Bagian 9).

## 13. Pilihan Anda

- Matikan Picalu kapan saja dengan sakelar utamanya.
- Gunakan mode Lalu Lintas Rendah (aktif secara bawaan) atau mode Data Halaman Saja untuk mengurangi atau menghentikan permintaan latar belakang Picalu ke YouTube (Dasbor > AI Cerdas).
- Untuk setiap aturan, pilih permukaan dan sumber YouTube yang digunakannya (judul dan channel, kategori, deskripsi dan tag, thumbnail dan frame video, subtitel dan transkrip) serta apakah aturan menjeda video selama pemutaran.
- Matikan pemahaman AI Cerdas dan gunakan pencocokan kata kunci saja, atau jangan pernah mengunduh paket model.
- Matikan pencatatan diagnostik, serta hapus riwayat Aktivitas dan log diagnostik (Dasbor > Aktivitas & Diagnostik).
- Bersihkan embedding yang di-cache atau hapus file model yang diunduh (Dasbor > AI Cerdas, Mode lanjutan).
- Hapus aturan individual atau semua aturan (Dasbor > Topik Saya).
- Hapus preferensi tema dan bahasa lokal Situs Web (`picalu_site_theme` dan `picalu_site_lang`) kapan saja melalui pengaturan data situs browser Anda.
- Hapus instalasi Picalu untuk menghapus semua yang telah disimpannya.

## 14. Hak Anda

Informasi yang disimpan oleh ekstensi di perangkat Anda berada di bawah kendali Anda dan dapat dilihat, diekspor, atau dihapus dengan opsi di Bagian 13; kami tidak dapat mengakses atau menghapusnya untuk Anda karena kami tidak memilikinya. Untuk data pribadi yang diproses sehubungan dengan Bagian 9 dan 10, Anda mungkin memiliki hak, bergantung pada tempat tinggal Anda (termasuk di UE, EEA, dan Inggris Raya), untuk mengakses, mengoreksi, menghapus, atau membatasi penggunaan kami atas data tersebut, mengajukan keberatan atas dasar yang berkaitan dengan situasi khusus Anda terhadap pemrosesan berdasarkan kepentingan sah (Pasal 21 GDPR), dan menerima data yang Anda berikan dalam format yang portabel. Karena kami tidak menerima atau memiliki akses ke log server GitHub Pages (Bagian 10.1), permintaan mengenai log hosting tersebut harus ditujukan kepada GitHub berdasarkan Pernyataan Privasi Umumnya.

Untuk menggunakan hak Anda sehubungan dengan data yang kami simpan, hubungi kami di alamat email di atas. Anda juga berhak mengajukan keluhan kepada otoritas pengawas perlindungan data, seperti Garante per la protezione dei dati personali Italia (https://www.garanteprivacy.it) atau otoritas tempat Anda biasa tinggal, bekerja, atau tempat dugaan pelanggaran terjadi.

## 15. Keamanan

Informasi tersimpan Picalu dilindungi oleh profil browser dan perangkat Anda. Siapa pun yang memiliki akses ke profil browser Anda mungkin dapat melihat aturan dan riwayat Aktivitas Anda, jadi lindungi perangkat dan profil Anda dengan semestinya. Situs Web disajikan melalui HTTPS, dan semua permintaan jaringan yang dibuat oleh ekstensi menggunakan HTTPS.

## 16. Anak-Anak

Picalu adalah alat untuk khalayak umum dan tidak ditujukan bagi anak-anak. Kami tidak dengan sengaja menerima informasi pribadi dari anak-anak; jika Anda yakin seorang anak telah mengirimkan informasi pribadi kepada kami, hubungi kami dan kami akan menghapusnya. Penggunaan YouTube itu sendiri tetap tunduk pada persyaratan usia YouTube.

## 17. Perubahan atas Kebijakan Ini

Jika kami mengubah cara Picalu atau Situs Web menangani informasi, misalnya dengan menambahkan fitur berbayar opsional, iklan, atau koneksi jaringan baru, kami akan memperbarui Kebijakan ini dan tanggal "Terakhir diperbarui" serta menjelaskan perubahan tersebut secara jelas di dalam Picalu sebelum berlaku, dengan meminta persetujuan Anda apabila diwajibkan oleh hukum atau kebijakan Chrome Web Store. Versi terkini dipublikasikan di repositori Picalu (github.com/st1vms/Picalu), di Situs Web (https://picalu.app/privacy.html), dan ditautkan dari halaman Chrome Web Store.

## 18. Non-Afiliasi

Picalu adalah ekstensi independen dan tidak berafiliasi dengan, didukung oleh, atau disponsori oleh Google LLC atau YouTube. YouTube adalah merek dagang Google LLC.
