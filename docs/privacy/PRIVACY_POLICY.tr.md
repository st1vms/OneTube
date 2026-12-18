# Picalu Gizlilik Politikası

**Yürürlük tarihi:** 18 Aralık 2026  
**Son güncelleme:** 18 Aralık 2026  
**Yayıncı ve veri sorumlusu:** Stefano Raneri (İtalya'da yerleşik)  
**İletişim:** stefano.maria.salvatore@gmail.com  

## 1. Özet

Bu Politika, hem Picalu tarayıcı uzantısının hem de https://picalu.app adresindeki Picalu web sitesinin ("Web Sitesi") bilgileri nasıl işlediğini açıklar.

Picalu, belirlediğiniz kurallara göre YouTube içeriğini filtreleyen, vurgulayan, tekilleştiren ve izleyen Chromium tabanlı tarayıcılar için bir uzantıdır (Manifest V3). "Kabul et ve devam et" seçeneğini belirleyerek ilk çalıştırma bildirimini kabul edene kadar hiçbir YouTube sayfasını işlemez. Anahtar kelime eşleştirmesi ve yapay zekâ analizi cihazınızda çalışır. Uzantı için sunucu işletmeyiz ve ne uzantı ne de Web Sitesi analitik, telemetri veya reklam kodu içerir. Kurallarınızı, etkinlik geçmişinizi veya Picalu'nun analiz ettiği YouTube içeriğini asla almayız ve bu bilgileri satmaz veya paylaşmayız.

Uzantı çalışmak için iki dış hizmete bağlanır: gördüğünüz videolar hakkında bilgi almak için YouTube'a ve yalnızca bir Akıllı Yapay Zekâ model paketi indirmeyi seçerseniz Hugging Face'e. Bölüm 6 bunların her birinin ne aldığını açıklar. Web Sitesi, çerez veya izleme olmadan GitHub Pages üzerinde barındırılan statik bir sitedir; Bölüm 10 siteyi ziyaret ettiğinizde neler olduğunu açıklar.

## 2. Bu Politikadan Kim Sorumludur?

Picalu ve Web Sitesi, İtalya'da yerleşik Stefano Raneri ("biz", "bize" veya "bizim") tarafından yayımlanmaktadır. Bu Politika veya veri uygulamalarımız hakkındaki sorular stefano.maria.salvatore@gmail.com adresine gönderilebilir.

Picalu uzantısı bilgilerinizi kendi cihazınızda işlediğinden, bu bilgileri toplamayız veya elimizde tutmayız. AB Genel Veri Koruma Tüzüğü ("GDPR") uyarınca, yalnızca bize doğrudan gönderdiğiniz kişisel veriler (Bölüm 9) ve Web Sitesini barındırma sağlayıcımız aracılığıyla erişilebilir kılmak (Bölüm 10) için veri sorumlusu olarak hareket ederiz.

## 3. Picalu'nun Cihazınızda İşlediği Bilgiler

**3.1 Kurallarınız ve ayarlarınız.** Konu etiketleri, anahtar kelimeler, kanal adları, eşleşme eşikleri, her kuralın kullandığı YouTube alanları ve kaynakları, vurgu renkleri, yerleşik kural anahtarları ("Sponsorlu Video/Shorts'ları Gizle" ve "NSFW İçeriği Gizle" gibi), Akıllı Yapay Zekâ ve donanım tercihleri, ağ ayarları (Düşük Trafik ve Yalnızca Sayfa Verisi modları), arayüz tercihleri (Açık/Koyu tema ve arayüz dili tercihi dahil) ve ilk çalıştırma bildirimini kabul ettiğinize ve ne zaman ettiğinize dair bir kayıt.

**3.2 YouTube sayfa içeriği ve video bilgileri.** www.youtube.com adresinde gezindiğinizde Picalu, görüntülenen videoları ve Shorts'ları belirlemek için bu sayfaların YouTube'dan aldığı veriler dahil olmak üzere açtığınız YouTube sayfalarını okur. Bu videolar için video kimliklerini, başlıkları, kanal adlarını ve bağlantılarını, açıklamaları, etiketleri, kategorileri, yapılandırılmış bilgileri (oyun, dizi, konum ve bölümler gibi), altyazıları ve konuşma dökümlerini, yaş kısıtlaması ve sponsorlu içerik etiketlerini ve küçük resimleri işler.

**3.3 Video kareleri.** Bir kural oynatma sırasında eşleşen videoları duraklatıp bulanıklaştırmaya ayarlandığında ve görsel eşleştirme etkinken Picalu, YouTube izleme sayfalarında oynatılan videodan düşük bir hızda (varsayılan olarak saniyede 0,5 kare, Gelişmiş modda ayarlanabilir) küçültülmüş kareler örnekler. Kareler bellekte analiz edilir ve asla kaydedilmez.

**3.4 Test için sağladığınız içerik.** Canlı Kural Test Alanı'nda (Gelişmiş mod) kurallarınızı test etmek için bir YouTube bağlantısı yapıştırabilir, bir başlık veya altyazı parçası girebilir ya da bilgisayarınızdan bir görsel dosyası seçebilirsiniz. Picalu bağlantılı videonun herkese açık bilgilerini YouTube'dan alır ve her şeyi cihazınızda analiz eder. Seçtiğiniz görseller hiçbir yere yüklenmez.

**3.5 Picalu'nun türettiği bilgiler.** Picalu; neleri gizleyeceğine, vurgulayacağına veya duraklatacağına karar vermek için eşleşme puanları ve sonuçlarıyla birlikte video metinlerinin, küçük resimlerin, altyazıların, kanalların ve kurallarınızın sayısal temsillerini ("gömme vektörleri") oluşturur.

**3.6 Etkinlik geçmişi ve tanılama günlükleri.** Picalu bir videoyu her gizlediğinde, vurguladığında veya duraklattığında, neden işlem yaptığını görebilmeniz için video kimliği, başlık, kanal adı, ilgili kural, eşleşen alıntı ve puan ile yerel bir Etkinlik geçmişi girişi kaydeder. Picalu ayrıca Gelişmiş modda görüntüleyebileceğiniz teknik tanılama günlüklerini tutar. Tanılama günlüğü varsayılan olarak açıktır ve Kontrol Paneli > Etkinlik ve Tanılama bölümünden kapatılabilir. Picalu; çerezlerin, kimlik doğrulama üstbilgilerinin, API anahtarlarının, imzalı altyazı URL'lerinin, arama sorgularının ve diğer URL parametrelerinin, ham görsellerin veya karelerin, gömme vektörlerinin ve tam açıklamaların veya konuşma dökümlerinin her iki günlüğe de yazılmayacağı şekilde tasarlanmıştır.

## 4. Picalu Bu Bilgileri Nasıl Kullanır?

Picalu yukarıda açıklanan bilgileri yalnızca uzantıda gördüğünüz özellikleri sağlamak için kullanır: videoları kurallarınızla eşleştirmek; onları gizlemek, maskelemek, vurgulamak, tekilleştirmek veya duraklatmak; bir videonun neden eşleştiğini göstermek; sayfa istatistiklerini görüntülemek ve sorun gidermenize yardımcı olmak. Bu bilgiler reklam, profil oluşturma veya bu özelliklerle ilgisi olmayan herhangi bir amaç için kullanılmaz.

## 5. Bilgilerin Nerede ve Ne Kadar Süreyle Saklandığı

Picalu'nun sakladığı her şey cihazınızdaki tarayıcı profilinizde depolanır:

- chrome.storage.local: kurallarınız, ayarlarınız, kümülatif sayımlar ve—yalnızca "Gösterilen videoları hatırla" seçeneğini açıkça etkinleştirdiğiniz Gizle kuralları için—o kuralda elle gösterdiğiniz YouTube video kimlikleri (kural başına sınırlıdır; ayar kapatıldığında veya kural silindiğinde anında silinir).
- IndexedDB: karşılaştığınız videolar için önbelleğe alınmış gömme vektörleri (belirlediğiniz sınıra kadar her video kimliğiyle saklanır, varsayılan olarak 5.000 video), kurallar, kanallar ve yerleşik yapay zekâ başlangıç çapa vektörleri (hızlı yeniden yüklemeler için yerel olarak tutulur); Etkinlik geçmişi (belirlediğiniz sınıra kadar, varsayılan olarak 1.000 giriş); tanılama günlükleri (varsayılan olarak en fazla 4.000 giriş); ve bir model paketi indirilirken geçici ilerleme verileri.
- Cache Storage: indirilen yapay zekâ model dosyaları.
- localStorage: Açık/Koyu tema tercihiniz (`ytai_ui_theme`), arayüz dili tercihiniz (`ytai_ui_lang`) ve Rehber panelinin daraltılmış olup olmadığı gibi küçük arayüz durumları.

YouTube'dan alınan bilgiler Picalu çalışırken kısa süreliğine bellekte de tutulur. Kareler ve görseller yalnızca bellekte işlenir. Saklanan bilgiler, bu sınırlar kapsamında yenileriyle değiştirilene, siz onları silene veya Picalu'yu kaldırana kadar kalır; Picalu'yu kaldırdığınızda tarayıcınız uzantının depolamasını siler. Gömme önbelleği ve Etkinlik geçmişi YouTube sayfalarınızda görünen videoları listelediğinden, YouTube gezinmenizin bir bölümünü yansıtırlar.

## 6. Ağ Bağlantıları

**6.1 YouTube.** YouTube sayfalarınızda görünen videoları ve Canlı Kural Test Alanı'nda test ettiğiniz videoları değerlendirmek için Picalu, herkese açık video bilgilerini, altyazıları veya konuşma dökümlerini ve küçük resimleri almak üzere uzantının arka plan işleminden ve YouTube sayfasının içinden youtube.com ve i.ytimg.com adreslerine kendi isteklerini gönderir. Bu istekler söz konusu videoları tanımlar. Varsayılan olarak YouTube çerezleriniz olmadan gönderilirler. Picalu yalnızca YouTube izlediğiniz videonun altyazıları veya konuşma dökümü için ya da başlattığınız bir Canlı Kural Test Alanı sorgusu için çerezsiz bir isteği reddettiğinde tarayıcınızın YouTube çerezleriyle yeniden dener; YouTube bu yeniden denemeleri, YouTube sayfasının kendisi tarafından yapılan isteklerle aynı şekilde YouTube veya Google hesabınızla ilişkilendirebilir. Küçük resim istekleri her zaman çerezsiz gönderilir. Picalu isteklerini hız düzenlemesine tabi tutar ve YouTube bir hız sınırı bildirdiğinde geri çekilir. YouTube'un arka plan işleminden gönderilen istekleri kabul etmesi için Picalu, kaynak (origin) ve yönlendiren (referrer) olarak YouTube'un adresini ayarlayan bir tarayıcı ağ kuralı uygular. Bu kural yalnızca Picalu'nun video bilgileri, altyazılar ve konuşma dökümleri için kullandığı dört YouTube adresini kapsar; yalnızca uzantının kendisinin başlattığı isteklere uygulanır; YouTube sekmelerinizin yaptığı hiçbir isteği değiştirmez ve Picalu duraklatıldığında, siz ilk çalıştırma bildirimini kabul etmeden önce ve Yalnızca Sayfa Verisi modunda kaldırılır. YouTube'un bu istekleri nasıl ele aldığı Google'ın Gizlilik Politikası'na tabidir.

**6.2 Düşük Trafik ve Yalnızca Sayfa Verisi modları.** Varsayılan olarak açık olan Düşük Trafik modu daha sıkı hız düzenlemesi ve sayfa başına sınırlar uygular, video başına dört kare yerine bir kapak küçük resmi tarar ve akış kartları için ikincil bilgi sorgularını atlar. Varsayılan olarak kapalı olan Yalnızca Sayfa Verisi modu, video bilgileri ve altyazılar için youtube.com adresine yapılan arka plan isteklerini durdurur ve Bölüm 6.1'de açıklanan ağ kuralını kaldırır, böylece Picalu halihazırda YouTube sayfasında yüklenmiş bilgilere güvenir. Yalnızca Sayfa Verisi modunda Picalu yine de i.ytimg.com'dan küçük resimler alabilir, izlediğiniz video için YouTube sayfası içinden altyazı isteyebilir ve başlattığınız Canlı Kural Test Alanı sorgularını gerçekleştirebilir. Her iki modu da Kontrol Paneli > Akıllı Yapay Zekâ bölümünden değiştirebilirsiniz.

**6.3 Hugging Face (Chrome Web Store sürümü, yalnızca seçerseniz).** Bir Akıllı Yapay Zekâ model paketi (EmbeddingGemma-300M ve/veya SigLIP 2 Base) indirmek için tıklarsanız Picalu, herkese açık model dosyalarını doğrudan Hugging Face'ten (huggingface.co ile huggingface.co ve hf.co alt alan adları) indirir. Her web sitesinde olduğu gibi Hugging Face de IP adresinizi ve standart tarayıcı istek bilgilerini alır. Kurallarınızı, YouTube bilgilerinizi veya etkinliğinizi almaz. Bu bilgiler Hugging Face'in kendi gizlilik politikasına tabidir. İndirmeden sonra Akıllı Yapay Zekâ cihazınızda çalışır. Modeller dahil edilerek derlenen Picalu sürümleri ("paketlenmiş" derlemeler) Hugging Face'e bağlanmaz.

**6.4 Başka bağlantı yoktur.** Picalu tarafımızca işletilen hiçbir sunucuya bağlanmaz ve analitik, telemetri, çökme bildirimi veya reklam hizmetleri kullanmaz. Tüm ağ istekleri HTTPS kullanır.

## 7. Bilgilerin Paylaşılması

Bilgilerinizi satmaz, kiralamaz veya paylaşmayız ve Picalu bunları Bölüm 6'da açıklanan YouTube ve Hugging Face istekleri dışında kimseye aktarmaz. Bilgiler yalnızca siz dışa aktarıp paylaşmayı seçerseniz cihazınızdan ayrılır.

## 8. Oluşturduğunuz Dışa Aktarımlar

Kurallarınızı bir JSON dosyası olarak dışa aktarabilir (Kontrol Paneli > Konularım) ve Gelişmiş modda bir tanılama raporunu dışa aktarabilir veya kopyalayabilirsiniz (Kontrol Paneli > Etkinlik ve Tanılama). Yalnızca Dışa Aktar veya Kopyala'ya tıkladığınızda bir dosya oluşturulur ve hiçbir yere otomatik olarak hiçbir şey gönderilmez.

Bir tanılama raporu; Picalu sürümü ve derlemesi, tarayıcı ve işletim sistemi ayrıntıları, işlemci, bellek ve grafik yetenekleri, yapay zekâ modeli ve önbellek durumu, ayarlar, süreler, puanlar ve hata mesajları dahil teknik bilgiler içerir. Varsayılan olarak video kimlikleri, başlıklar, kanal adları ve kullanıcı adları, eşleşen alıntılar ve kural adlarınız ile anahtar kelimeleriniz, söz konusu dışa aktarım için oluşturulan tek yönlü takma adlarla (vid_*, chan_*, rule_* ve kw_* gibi) değiştirilir. "Hassas verileri dahil et" seçeneğini işaretlerseniz rapor bu ayrıntıları sansürlenmemiş olarak içerir; bu seçenek varsayılan olarak kapalıdır ve sayfadan ayrıldığınızda sıfırlanır. Lütfen paylaşmadan önce her raporu inceleyin ve sansürlenmemiş raporları herkese açık GitHub sorunları gibi halka açık yerlerde paylaşmayın.

## 9. Bize Doğrudan Gönderdiğiniz Bilgiler

Bizimle e-posta yoluyla iletişime geçerseniz, GitHub'da bir sorun bildirirseniz veya Discord topluluğumuz aracılığıyla ulaşırsanız; e-posta adresiniz, GitHub veya Discord kullanıcı adınız, mesajınız ve eklediğiniz herhangi bir tanılama raporu veya dosya gibi göndermeyi seçtiğiniz bilgileri alırız. İletişim bilgileriniz ve mesaj içeriğiniz yanıt vermemiz veya talebinizi incelememiz için gerekli olsa da bu bilgileri sağlamak isteğe bağlıdır.

Bu bilgileri yalnızca size yanıt vermek, bildirdiğiniz sorunu araştırıp düzeltmek ve Picalu'nun güvenilirliğini artırmak için kullanırız. GDPR kapsamındaki yasal dayanağımız, Picalu'yu destekleme ve sorunuzu yanıtlama konusundaki meşru menfaatimiz veya bir sözleşme akdetmeden önce ya da bir sözleşmeyi ifa ederken talebiniz üzerine adım atmaktır (GDPR Madde 6(1)(f) ve Madde 6(1)(b)). Bir tanılama raporunu yalnızca bu amaçla bize gönderdiğinizde okuruz ve bize gönderdiğiniz kişisel verileri GDPR Madde 22 anlamında otomatik karar alma veya profil oluşturma için kullanmayız.

stefano.maria.salvatore@gmail.com adresine gönderilen destek e-postaları, e-posta barındırma sağlayıcımız olarak hareket eden Google LLC'nin Gmail hizmeti aracılığıyla işlenir. Doğrudan e-posta yazışmalarını yalnızca talebinizi ve olası takipleri ele almak için gerektiği süre boyunca saklarız—genellikle çözülen destek e-postalarını 12 ay içinde sileriz—yasal hak taleplerini tesis etmek, kullanmak veya savunmak için daha uzun bir süre gerekmedikçe.

Herkese açık GitHub sorunlarında veya topluluk Discord kanallarında paylaştığınız içerikler diğer kullanıcılar tarafından görülebilir ve duruma göre GitHub'ın Genel Gizlilik Bildirimi (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) veya Discord'un Gizlilik Politikası (https://discord.com/privacy) kapsamındadır. Lütfen herkese açık GitHub sorunlarında veya topluluk Discord kanallarında sansürlenmemiş tanılama raporları veya özel bilgiler paylaşmayın.

## 10. Picalu Web Sitesi (picalu.app)

**10.1 Barındırma ve sunucu günlükleri.** https://picalu.app adresindeki Web Sitesi, tarafımızca işletilen ayrı bir CDN veya vekil sunucu olmadan doğrudan GitHub, Inc. (Amerika Birleşik Devletleri) tarafından işletilen bir barındırma hizmeti olan GitHub Pages üzerinde barındırılan statik bir sitedir. Web Sitesini ziyaret ettiğinizde tarayıcınız doğrudan GitHub Pages'a bağlanır; GitHub Pages sayfaları sunmak, kötüye kullanımı önlemek ve barındırma hizmetinin güvenliği ile güvenilirliğini sürdürmek amacıyla IP adresinizi ve standart HTTP istek meta verilerini (istenen yol, tarih ve saat, yönlendiren URL ve tarayıcı kullanıcı aracısı gibi) alır ve geçici olarak günlüğe kaydedebilir. Bu sunucu günlüklerini almayız ve bunlara erişimimiz yoktur. Web Sitesini GitHub Pages aracılığıyla erişilebilir kılmak, proje belgelerini ve indirme bağlantılarını güvenli ve güvenilir biçimde sağlama konusundaki meşru menfaatimize dayanır (GDPR Madde 6(1)(f)). GitHub'ın barındırma günlüklerini işlemesi GitHub'ın Genel Gizlilik Bildirimi'nde (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) daha ayrıntılı açıklanmaktadır.

**10.2 Çerez, izleyici veya üçüncü taraf varlık yoktur.** Web Sitesi çerez ayarlamaz ve analitik, telemetri, reklam betikleri, izleme pikselleri, harici yerleştirmeler veya uzak yazı tipi/varlık CDN'leri kullanmaz. Web Sitesindeki etkileşimli simülatör tamamen tarayıcınızda yerleşik örnek veriler kullanarak çalışır ve hiçbir yere hiçbir bilgi göndermez.

**10.3 Yerel tema ve dil tercihleri.** Web Sitesinde Koyu ve Açık mod arasında geçiş yaparsanız veya bir görüntüleme dili seçerseniz, sitenin ziyaretler arasında tercih ettiğiniz görünümü ve dili hatırlaması için seçimleriniz tarayıcınızın `localStorage` alanında `picalu_site_theme` ve `picalu_site_lang` anahtarları altında kaydedilir (tek seferlik dil önerisi kapatması yalnızca geçerli sekmeniz için `sessionStorage` içinde tutulur). Bu depolama kesinlikle işlevseldir, asla cihazınızdan ayrılmaz, izleme için kullanılmaz ve tarayıcınızın site verileri ayarlarından istediğiniz zaman temizlenebilir.

**10.4 Harici bağlantılar.** Web Sitesi GitHub, Discord, Chrome Web Store ve Google'ın Gemma koşulları gibi harici hizmetlere bağlantı verir. Bir harici bağlantıyı izlediğinizde, ziyaretiniz o üçüncü taraf hizmetin gizlilik politikasına tabi olur.

## 11. Uluslararası Veri Aktarımları

GitHub, Inc. (GitHub Pages ve GitHub Issues'u işleten), Google LLC (Gmail'i işleten) ve Discord Inc. (bizimle Discord üzerinden iletişime geçerseniz) Amerika Birleşik Devletleri merkezlidir. Buna göre, Bölüm 9 ve 10'da açıklandığı şekilde Web Sitesini ziyaret ettiğinizde veya bu kanallar aracılığıyla bize soru gönderdiğinizde kişisel veriler Avrupa Ekonomik Alanı ("AEA") ve Birleşik Krallık dışındaki ülkelere aktarılabilir ve buralarda işlenebilir.

Bu hizmet sağlayıcıları, AB–ABD Veri Gizliliği Çerçevesi (ve uygulanabildiği yerde bunun Birleşik Krallık Uzantısı) kapsamındaki sertifikasyon ve/veya Avrupa Komisyonu'nun Standart Sözleşme Maddeleri dahil olmak üzere GDPR Bölüm V uyarınca tanınan aktarım güvencelerine dayanmaktadır. Daha fazla ayrıntı her sağlayıcının gizlilik belgelerinde mevcuttur:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (uzantıdaki isteğe bağlı Akıllı Yapay Zekâ model indirmeleri): https://huggingface.co/privacy

## 12. Chrome Web Store Kullanıcı Verileri Politikası

Google API'lerinden alınan bilgilerin kullanımı, Sınırlı Kullanım gereksinimleri dahil olmak üzere Chrome Web Store Kullanıcı Verileri Politikası'na uyacaktır. Özellikle:

- Picalu verileri yalnızca tek amacını sağlamak ve iyileştirmek için kullanır: belirlediğiniz kurallara göre YouTube içeriğini filtrelemek ve vurgulamak.
- Veriler, bu amaç için gerekli olan YouTube ve Hugging Face istekleri dışında üçüncü taraflara aktarılmaz (Bölüm 6).
- Veriler asla satılmaz; kişiselleştirilmiş reklamcılık için asla kullanılmaz veya aktarılmaz; reklam platformlarına, veri aracılarına veya diğer bilgi satıcılarına asla aktarılmaz ve kredi itibarını belirlemek veya borç verme amaçları için asla kullanılmaz.
- Destek için bize göndermeyi seçtiğiniz bir tanılama raporu veya başka bir bilgi dışında verilerinizi okumayız (Bölüm 9).

## 13. Seçenekleriniz

- Ana anahtarı kullanarak istediğiniz zaman Picalu'yu kapatın.
- Picalu'nun YouTube'a yaptığı arka plan isteklerini azaltmak veya durdurmak için Düşük Trafik modunu (varsayılan olarak açık) veya Yalnızca Sayfa Verisi modunu kullanın (Kontrol Paneli > Akıllı Yapay Zekâ).
- Her kural için kullandığı YouTube alanlarını ve kaynaklarını (başlık ve kanal, kategori, açıklamalar ve etiketler, küçük resimler ve video kareleri, altyazılar ve konuşma dökümleri) ve oynatma sırasında videoları duraklatıp duraklatmayacağını seçin.
- Akıllı Yapay Zekâ anlayışını kapatın ve yalnızca anahtar kelime eşleştirmesi kullanın ya da hiçbir zaman model paketi indirmeyin.
- Tanılama günlüğünü kapatın ve Etkinlik geçmişi ile tanılama günlüklerini temizleyin (Kontrol Paneli > Etkinlik ve Tanılama).
- Önbelleğe alınmış gömme vektörlerini temizleyin veya indirilen model dosyalarını silin (Kontrol Paneli > Akıllı Yapay Zekâ, Gelişmiş mod).
- Tek tek kuralları veya tüm kuralları silin (Kontrol Paneli > Konularım).
- Tarayıcınızın site verileri ayarlarından Web Sitesinin yerel tema ve dil tercihlerini (`picalu_site_theme` ve `picalu_site_lang`) istediğiniz zaman temizleyin.
- Sakladığı her şeyi kaldırmak için Picalu'yu kaldırın.

## 14. Haklarınız

Uzantı tarafından cihazınızda saklanan bilgiler sizin kontrolünüz altındadır ve Bölüm 13'teki seçeneklerle görüntülenebilir, dışa aktarılabilir veya silinebilir; elimizde olmadığı için bunlara sizin adınıza erişemeyiz veya bunları silemeyiz. Bölüm 9 ve 10 ile bağlantılı olarak işlenen kişisel veriler için, yaşadığınız yere bağlı olarak (AB, AEA ve Birleşik Krallık dahil), bunlara erişme, bunları düzeltme, silme veya kullanımımızı kısıtlama, özel durumunuzla ilgili gerekçelerle meşru menfaatlere dayalı işlemeye itiraz etme (GDPR Madde 21) ve sağladığınız verileri taşınabilir bir formatta alma hakkına sahip olabilirsiniz. GitHub Pages sunucu günlüklerini (Bölüm 10.1) almadığımız ve bunlara erişimimiz olmadığı için, bu barındırma günlüklerine ilişkin talepler Genel Gizlilik Bildirimi kapsamında doğrudan GitHub'a yönlendirilmelidir.

Elinde tuttuğumuz verilere ilişkin haklarınızı kullanmak için yukarıdaki e-posta adresinden bizimle iletişime geçin. Ayrıca İtalya'nın Garante per la protezione dei dati personali kurumu (https://www.garanteprivacy.it) veya olağan olarak ikamet ettiğiniz, çalıştığınız ya da iddia edilen bir ihlalin gerçekleştiği yerdeki denetim makamı gibi bir veri koruma denetim makamına şikâyette bulunma hakkına da sahipsiniz.

## 15. Güvenlik

Picalu'nun sakladığı bilgiler tarayıcı profiliniz ve cihazınız tarafından korunur. Tarayıcı profilinize erişimi olan herkes kurallarınızı ve Etkinlik geçmişinizi görebilir, bu nedenle cihazınızı ve profilinizi buna göre koruyun. Web Sitesi HTTPS üzerinden sunulur ve uzantı tarafından yapılan tüm ağ istekleri HTTPS kullanır.

## 16. Çocuklar

Picalu genel kitleye yönelik bir araçtır ve çocuklara yönelik değildir. Çocuklardan bilerek kişisel bilgi almayız; bir çocuğun bize kişisel bilgi gönderdiğine inanıyorsanız bizimle iletişime geçin, silelim. YouTube'un kendisinin kullanımı YouTube'un yaş gereksinimlerine tabi olmaya devam eder.

## 17. Bu Politikadaki Değişiklikler

Örneğin isteğe bağlı ücretli özellikler, reklam veya yeni bir ağ bağlantısı ekleyerek Picalu'nun veya Web Sitesinin bilgileri işleme biçimini değiştirirsek, bu Politikayı ve "Son güncelleme" tarihini güncelleyeceğiz ve değişikliği yürürlüğe girmeden önce Picalu içinde belirgin bir şekilde açıklayacağız; yasanın veya Chrome Web Store politikasının gerektirdiği durumlarda onayınızı isteyeceğiz. Geçerli sürüm Picalu deposunda (github.com/st1vms/Picalu) ve Web Sitesinde (https://picalu.app/privacy.html) yayımlanır ve Chrome Web Store listelemesinden bağlantı verilir.

## 18. Bağlantısızlık

Picalu bağımsız bir uzantıdır ve Google LLC veya YouTube ile bağlantılı değildir, bunlar tarafından onaylanmamış veya desteklenmemektedir. YouTube, Google LLC'nin ticari markasıdır.
