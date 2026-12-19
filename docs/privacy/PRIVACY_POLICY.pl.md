# Polityka prywatności Picalu

**Data wejścia w życie:** 18 grudnia 2026  
**Ostatnia aktualizacja:** 18 grudnia 2026  
**Wydawca i administrator danych:** Stefano Raneri (z siedzibą we Włoszech)  
**Kontakt:** stefano.maria.salvatore@gmail.com  

## 1. Podsumowanie

Niniejsza Polityka wyjaśnia, w jaki sposób Picalu—zarówno rozszerzenie przeglądarki Picalu, jak i witryna Picalu pod adresem https://picalu.app („Witryna”)—przetwarza informacje.

Picalu to rozszerzenie dla przeglądarek opartych na silniku Chromium (Manifest V3), które filtruje, wyróżnia, deduplikuje i monitoruje treści YouTube zgodnie z regułami ustawionymi przez użytkownika. Nie przetwarza żadnej strony YouTube, dopóki nie zaakceptujesz informacji przy pierwszym uruchomieniu, wybierając «Akceptuj i kontynuuj». Dopasowywanie słów kluczowych i analiza AI działają na Twoim urządzeniu. Nie prowadzimy serwerów dla rozszerzenia, a ani rozszerzenie, ani Witryna nie zawierają kodu analitycznego, telemetrycznego ani reklamowego. Nigdy nie otrzymujemy Twoich reguł, historii aktywności ani treści YouTube analizowanych przez Picalu, i nie sprzedajemy ani nie udostępniamy takich informacji.

Aby działać, rozszerzenie łączy się z dwoma zewnętrznymi usługami: YouTube, w celu pobrania informacji o oglądanych filmach, oraz Hugging Face, wyłącznie jeśli zdecydujesz się pobrać pakiet modeli Inteligentnej AI. Sekcja 6 wyjaśnia, co otrzymuje każda z nich. Witryna jest statyczną stroną hostowaną w GitHub Pages bez plików cookie i śledzenia; Sekcja 10 wyjaśnia, co dzieje się podczas jej odwiedzania.

## 2. Kto odpowiada za niniejszą Politykę

Picalu i Witryna są publikowane przez Stefano Raneriego („my”, „nas” lub „nasz”), z siedzibą we Włoszech. Pytania dotyczące niniejszej Polityki lub naszych praktyk dotyczących danych można kierować na adres stefano.maria.salvatore@gmail.com.

Ponieważ rozszerzenie Picalu przetwarza Twoje informacje na Twoim własnym urządzeniu, nie zbieramy ani nie przechowujemy tych informacji. Na gruncie Ogólnego rozporządzenia o ochronie danych UE („RODO”) pełnimy rolę administratora danych wyłącznie w odniesieniu do danych osobowych, które przesyłasz nam bezpośrednio (Sekcja 9), oraz w zakresie udostępniania Witryny za pośrednictwem naszego dostawcy hostingu (Sekcja 10).

## 3. Informacje przetwarzane przez Picalu na Twoim urządzeniu

**3.1 Twoje reguły i ustawienia.** Etykiety tematów, słowa kluczowe, nazwy kanałów, progi dopasowania, powierzchnie i źródła YouTube wykorzystywane przez każdą regułę, kolory wyróżnienia, przełączniki wbudowanych reguł (takich jak «Ukrywaj sponsorowane filmy/Shorts» i «Ukrywaj treści NSFW»), preferencje Inteligentnej AI i sprzętu, ustawienia sieciowe (tryb niskiego ruchu i tryb tylko danych strony), preferencje interfejsu (w tym motyw Jasny/Ciemny i preferowany język interfejsu) oraz zapis potwierdzający zaakceptowanie informacji przy pierwszym uruchomieniu i jego datę.

**3.2 Zawartość stron YouTube i informacje o filmach.** Gdy przeglądasz www.youtube.com, Picalu odczytuje otwierane przez Ciebie strony YouTube, w tym dane otrzymywane przez te strony z YouTube, aby zidentyfikować wyświetlane filmy i Shorts. Dla tych filmów przetwarza identyfikatory filmów, tytuły, nazwy i linki kanałów, opisy, tagi, kategorie, informacje ustrukturyzowane (takie jak gra, program, lokalizacja i rozdziały), napisy i transkrypcje, oznaczenia ograniczeń wiekowych i treści sponsorowanych oraz miniatury.

**3.3 Klatki wideo.** Gdy reguła jest ustawiona tak, aby wstrzymywać i rozmywać pasujące filmy podczas odtwarzania, a dopasowanie wizualne jest aktywne, Picalu pobiera próbki pomniejszonych klatek z filmu odtwarzanego na stronach oglądania YouTube z niską częstotliwością (domyślnie 0,5 klatki na sekundę, z możliwością regulacji w Trybie zaawansowanym). Klatki są analizowane w pamięci operacyjnej i nigdy nie są zapisywane.

**3.4 Treści dostarczane do testów.** W Piaskownicy reguł na żywo (Tryb zaawansowany) możesz wkleić link YouTube, wpisać tytuł lub fragment napisów albo wybrać plik obrazu ze swojego komputera, aby przetestować reguły. Picalu pobiera publiczne informacje o wskazanym filmie z YouTube i analizuje wszystko na Twoim urządzeniu. Wybrane przez Ciebie obrazy nie są nigdzie przesyłane.

**3.5 Informacje wyliczane przez Picalu.** Picalu tworzy numeryczne reprezentacje („embeddingi”) tekstów filmów, miniatur, napisów, kanałów i Twoich reguł wraz z wynikami dopasowania, aby zdecydować, co ukryć, wyróżnić lub wstrzymać.

**3.6 Historia aktywności i logi diagnostyczne.** Za każdym razem, gdy Picalu ukrywa, wyróżnia lub wstrzymuje film, zapisuje lokalny wpis w Historii aktywności zawierający ID filmu, tytuł, nazwę kanału, zaangażowaną regułę, dopasowany fragment i wynik, abyś mógł sprawdzić przyczynę działania. Picalu prowadzi również techniczne logi diagnostyczne, które możesz przeglądać w Trybie zaawansowanym. Logowanie diagnostyczne jest domyślnie włączone i można je wyłączyć w Panel > Aktywność i diagnostyka. Picalu zostało zaprojektowane tak, aby pliki cookie, nagłówki uwierzytelniania, klucze API, podpisane adresy URL napisów, zapytania wyszukiwania i inne parametry URL, surowe obrazy lub klatki, wektory embeddingów oraz pełne opisy lub transkrypcje nie były zapisywane w żadnym z tych logów.

## 4. Jak Picalu wykorzystuje te informacje

Picalu wykorzystuje opisane wyżej informacje wyłącznie w celu zapewnienia funkcji widocznych w rozszerzeniu: dopasowywania filmów do Twoich reguł; ukrywania, zakrywania, wyróżniania, deduplikacji lub wstrzymywania ich; pokazywania powodu dopasowania filmu; wyświetlania statystyk strony; oraz pomocy w rozwiązywaniu problemów. Dane nie są wykorzystywane do reklam, profilowania ani żadnych celów niezwiązanych z tymi funkcjami.

## 5. Gdzie przechowywane są informacje i jak długo

Wszystko, co Picalu zachowuje, jest przechowywane w profilu przeglądarki na Twoim urządzeniu:

- chrome.storage.local: Twoje reguły, ustawienia, skumulowane liczniki oraz—wyłącznie dla reguł Ukryj, w których wyraźnie włączysz „Zapamiętuj odkryte filmy”—identyfikatory filmów YouTube odkrytych ręcznie dla danej reguły (z limitem na regułę i natychmiastowym czyszczeniem po wyłączeniu opcji lub usunięciu reguły).
- IndexedDB: buforowane embeddingi napotkanych filmów (zapisane z każdym ID filmu do ustawionego limitu, domyślnie 5 000 filmów), reguł, kanałów oraz wbudowane wektory kotwiczące uruchomienia AI (przechowywane lokalnie dla szybkiego ponownego ładowania); Historia aktywności (do ustawionego limitu, domyślnie 1 000 wpisów); logi diagnostyczne (domyślnie do 4 000 wpisów); oraz tymczasowe dane postępu podczas pobierania pakietu modeli.
- Cache Storage: pobrane pliki modeli AI.
- localStorage: drobny stan interfejsu, taki jak preferencja motywu Jasny/Ciemny (`ytai_ui_theme`), preferencja języka interfejsu (`ytai_ui_lang`) oraz informacja, czy panel przewodnika jest zwinięty.

Informacje pobrane z YouTube są również krótko utrzymywane w pamięci operacyjnej podczas działania Picalu. Klatki i obrazy są przetwarzane wyłącznie w pamięci. Zapisane informacje pozostają na urządzeniu do czasu ich zastąpienia w ramach powyższych limitów, usunięcia przez Ciebie lub odinstalowania Picalu; przeglądarka usuwa magazyn danych rozszerzenia podczas jego odinstalowywania. Ponieważ pamięć podręczna embeddingów i Historia aktywności wymieniają filmy, które pojawiły się na Twoich stronach YouTube, odzwierciedlają one część Twojego przeglądania YouTube.

## 6. Połączenia sieciowe

**6.1 YouTube.** Aby ocenić filmy pojawiające się na Twoich stronach YouTube oraz filmy testowane w Piaskownicy reguł na żywo, Picalu wysyła własne żądania do youtube.com i i.ytimg.com z procesu w tle rozszerzenia oraz z wnętrza strony YouTube w celu pobrania publicznych informacji o filmie, napisów lub transkrypcji oraz miniatur. Żądania te identyfikują wskazane filmy. Domyślnie są wysyłane bez Twoich plików cookie YouTube. Picalu ponawia próbę z plikami cookie YouTube Twojej przeglądarki wyłącznie wtedy, gdy YouTube odrzuci żądanie bez plików cookie dotyczące napisów lub transkrypcji oglądanego przez Ciebie filmu albo wyszukiwania w Piaskownicy reguł na żywo uruchomionego przez Ciebie; YouTube może powiązać takie ponowne próby z Twoim kontem YouTube lub Google w taki sam sposób jak żądania wysyłane przez samą stronę YouTube. Żądania miniatur są zawsze wysyłane bez plików cookie. Picalu reguluje tempo żądań i zwalnia, gdy YouTube sygnalizuje limit szybkości. Aby YouTube akceptował żądania wysyłane z procesu w tle, Picalu stosuje regułę sieciową przeglądarki ustawiającą adres YouTube jako origin i referrer. Reguła obejmuje wyłącznie cztery adresy YouTube używane przez Picalu do informacji o filmie, napisów i transkrypcji; dotyczy wyłącznie żądań inicjowanych przez samo rozszerzenie; nie zmienia żadnego żądania wysyłanego przez Twoje karty YouTube; oraz jest usuwana, gdy Picalu jest wstrzymane, przed zaakceptowaniem informacji przy pierwszym uruchomieniu oraz w trybie tylko danych strony. Polityka prywatności Google reguluje sposób, w jaki YouTube obsługuje te żądania.

**6.2 Tryb niskiego ruchu i tryb tylko danych strony.** Tryb niskiego ruchu, który jest domyślnie włączony, stosuje surowsze tempo i limity na stronę, skanuje 1 miniaturę okładki na film zamiast czterech klatek oraz pomija dodatkowe zapytania o informacje dla kart kanału. Tryb tylko danych strony, który jest domyślnie wyłączony, zatrzymuje żądania w tle do youtube.com o informacje o filmie i napisy oraz usuwa opisaną w Sekcji 6.1 regułę sieciową, dzięki czemu Picalu korzysta z informacji już załadowanych na stronie YouTube. W trybie tylko danych strony Picalu może nadal pobierać miniatury z i.ytimg.com, żądać napisów dla oglądanego przez Ciebie filmu z poziomu strony YouTube i wykonywać uruchamiane przez Ciebie wyszukiwania w Piaskownicy reguł na żywo. Oba tryby możesz zmienić w Panel > Inteligentna AI.

**6.3 Hugging Face (wersja Chrome Web Store, wyłącznie według Twojego wyboru).** Jeśli klikniesz, aby pobrać pakiet modeli Inteligentnej AI (EmbeddingGemma-300M i/lub SigLIP 2 Base), Picalu pobiera publiczne pliki modeli bezpośrednio z Hugging Face (huggingface.co oraz subdomeny huggingface.co i hf.co). Podobnie jak w przypadku każdej witryny internetowej, Hugging Face otrzymuje Twój adres IP i standardowe informacje żądania przeglądarki. Nie otrzymuje Twoich reguł, Twoich informacji z YouTube ani Twojej aktywności. Własna polityka prywatności Hugging Face reguluje te informacje. Po pobraniu Inteligentna AI działa na Twoim urządzeniu. Wersje Picalu zbudowane z włączonymi modelami (kompilacje „wbudowane” / „bundled”) nie łączą się z Hugging Face.

**6.4 Brak innych połączeń.** Picalu nie łączy się z żadnym serwerem obsługiwanym przez nas i nie korzysta z usług analityki, telemetrii, raportowania awarii ani reklam. Wszystkie żądania sieciowe korzystają z protokołu HTTPS.

## 7. Udostępnianie informacji

Nie sprzedajemy, nie wynajmujemy ani nie udostępniamy Twoich informacji, a Picalu nie przekazuje ich nikomu poza opisanymi w Sekcji 6 żądaniami do YouTube i Hugging Face. Informacje opuszczają Twoje urządzenie tylko wtedy, gdy je wyeksportujesz i zdecydujesz się je udostępnić.

## 8. Tworzone przez Ciebie eksporty

Możesz wyeksportować swoje reguły jako plik JSON (Panel > Moje tematy), a w Trybie zaawansowanym wyeksportować lub skopiować raport diagnostyczny (Panel > Aktywność i diagnostyka). Plik jest tworzony wyłącznie po kliknięciu Eksportuj lub Kopiuj, a nic nie jest wysyłane automatycznie gdziekolwiek indziej.

Raport diagnostyczny zawiera informacje techniczne, w tym wersję i kompilację Picalu, szczegóły przeglądarki i systemu operacyjnego, możliwości procesora, pamięci i grafiki, stan modeli AI i pamięci podręcznej, ustawienia, czasy, wyniki i komunikaty błędów. Domyślnie identyfikatory filmów, tytuły, nazwy i uchwyty kanałów, dopasowane fragmenty oraz nazwy i słowa kluczowe Twoich reguł są zastępowane jednokierunkowymi pseudonimami generowanymi dla danego eksportu (takimi jak vid_*, chan_*, rule_* i kw_*). Jeśli zaznaczysz «Uwzględnij dane wrażliwe», raport będzie zawierał te szczegóły w postaci niezanonimizowanej; opcja ta jest domyślnie wyłączona i resetuje się po opuszczeniu strony. Sprawdź każdy raport przed udostępnieniem i nie publikuj niezanonimizowanych raportów w publicznych miejscach, takich jak publiczne zgłoszenia GitHub.

## 9. Informacje przesyłane nam bezpośrednio

Jeśli skontaktujesz się z nami e-mailem, zgłosisz problem na GitHubie lub napiszesz do nas przez naszą społeczność Discord, otrzymamy informacje, które zdecydujesz się wysłać, takie jak adres e-mail, nazwa użytkownika GitHub lub Discord, treść wiadomości oraz ewentualnie załączony raport diagnostyczny lub plik. Podanie tych informacji jest dobrowolne, choć dane kontaktowe i treść wiadomości są potrzebne, abyśmy mogli odpowiedzieć lub zbadać Twoje zgłoszenie.

Wykorzystujemy te informacje wyłącznie w celu udzielenia Ci odpowiedzi, zbadania i usunięcia zgłoszonego problemu oraz poprawy niezawodności Picalu. Naszą podstawą prawną na gruncie RODO jest nasz prawnie uzasadniony interes polegający na wspieraniu Picalu i odpowiadaniu na Twoje zapytanie lub podjęcie działań na Twoje żądanie przed zawarciem umowy bądź wykonanie umowy (art. 6 ust. 1 lit. f oraz art. 6 ust. 1 lit. b RODO). Odczytujemy raport diagnostyczny wyłącznie wtedy, gdy wyślesz go nam w tym celu, i nie wykorzystujemy przesłanych przez Ciebie danych osobowych do zautomatyzowanego podejmowania decyzji ani profilowania w rozumieniu art. 22 RODO.

Wiadomości e-mail z prośbą o wsparcie wysyłane na adres stefano.maria.salvatore@gmail.com są przetwarzane za pośrednictwem usługi Gmail firmy Google LLC, która działa jako nasz dostawca hostingu poczty elektronicznej. Przechowujemy bezpośrednią korespondencję e-mail wyłącznie tak długo, jak jest to konieczne do obsługi Twojego zgłoszenia i ewentualnych dalszych pytań—zazwyczaj usuwając rozwiązane wiadomości wsparcia w ciągu 12 miesięcy—chyba że dłuższy okres jest wymagany do ustalenia, dochodzenia lub obrony roszczeń prawnych.

Treści publikowane w publicznych zgłoszeniach GitHub lub na kanałach społecznościowych Discord są widoczne dla innych użytkowników i podlegają odpowiednio Ogólnemu oświadczeniu o ochronie prywatności GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) lub Polityce prywatności Discord (https://discord.com/privacy). Prosimy nie publikować niezanonimizowanych raportów diagnostycznych ani prywatnych informacji w publicznych zgłoszeniach GitHub lub na kanałach społecznościowych Discord.

## 10. Witryna Picalu (picalu.app)

**10.1 Hosting i logi serwera.** Witryna pod adresem https://picalu.app jest stroną statyczną hostowaną bezpośrednio w GitHub Pages, usłudze hostingowej obsługiwanej przez GitHub, Inc. (Stany Zjednoczone), bez oddzielnego CDN ani serwera proxy obsługiwanego przez nas. Gdy odwiedzasz Witrynę, Twoja przeglądarka łączy się bezpośrednio z GitHub Pages, który otrzymuje i może tymczasowo rejestrować Twój adres IP oraz standardowe metadane żądania HTTP (takie jak żądana ścieżka, data i godzina, adres URL odsyłający oraz user-agent przeglądarki) w celu dostarczania stron, zapobiegania nadużyciom oraz utrzymania bezpieczeństwa i niezawodności usługi hostingowej. Nie otrzymujemy tych logów serwera ani nie mamy do nich dostępu. Udostępnianie Witryny za pośrednictwem GitHub Pages opiera się na naszym prawnie uzasadnionym interesie polegającym na bezpiecznym i niezawodnym udostępnianiu dokumentacji projektu i linków do pobrania (art. 6 ust. 1 lit. f RODO). Przetwarzanie logów hostingowych przez GitHub jest szerzej opisane w Ogólnym oświadczeniu o ochronie prywatności GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Brak plików cookie, trackerów i zewnętrznych zasobów.** Witryna nie zapisuje żadnych plików cookie i nie używa analityki, telemetrii, skryptów reklamowych, pikseli śledzących, osadzeń zewnętrznych ani zdalnych CDN czcionek lub zasobów. Interaktywny symulator w Witrynie działa całkowicie w Twojej przeglądarce z użyciem wbudowanych przykładowych danych i nie wysyła żadnych informacji nigdzie indziej.

**10.3 Lokalne preferencje motywu i języka.** Jeśli przełączysz tryb Ciemny i Jasny lub wybierzesz język wyświetlania w Witrynie, Twoje wybory zostaną zapisane w `localStorage` przeglądarki pod kluczami `picalu_site_theme` i `picalu_site_lang`, aby strona pamiętała preferowany wygląd i język między wizytami (jednorazowe odrzucenie sugestii języka jest przechowywane wyłącznie w `sessionStorage` dla bieżącej karty). Ten zapis ma charakter wyłącznie funkcjonalny, nigdy nie opuszcza Twojego urządzenia, nie służy do śledzenia i może zostać wyczyszczony w dowolnym momencie w ustawieniach danych witryn przeglądarki.

**10.4 Linki zewnętrzne.** Witryna zawiera linki do usług zewnętrznych, takich jak GitHub, Discord, Chrome Web Store i warunki Gemma firmy Google. Po przejściu pod zewnętrzny link wizytę reguluje polityka prywatności danej usługi zewnętrznej.

## 11. Międzynarodowe przekazywanie danych

GitHub, Inc. (obsługujący GitHub Pages i GitHub Issues), Google LLC (obsługujący Gmail) oraz Discord Inc. (jeśli skontaktujesz się przez Discord) mają siedzibę w Stanach Zjednoczonych. W związku z tym, gdy odwiedzasz Witrynę lub przesyłasz nam zapytania tymi kanałami zgodnie z opisem w Sekcjach 9 i 10, dane osobowe mogą być przekazywane i przetwarzane w krajach spoza Europejskiego Obszaru Gospodarczego („EOG”) i Zjednoczonego Królestwa.

Ci dostawcy usług opierają się na uznanych zabezpieczeniach przekazywania danych na mocy Rozdziału V RODO, w tym certyfikacji w ramach EU–US Data Privacy Framework (oraz jego brytyjskiego rozszerzenia, tam gdzie ma zastosowanie) i/lub Standardowych Klauzul Umownych Komisji Europejskiej. Dalsze szczegóły są dostępne w dokumentacji prywatności każdego dostawcy:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (opcjonalne pobieranie modeli Inteligentnej AI w rozszerzeniu): https://huggingface.co/privacy

## 12. Zasady dotyczące danych użytkowników w Chrome Web Store

Korzystanie z informacji otrzymanych z interfejsów API Google odbywa się zgodnie z zasadami Chrome Web Store User Data Policy, w tym z wymaganiami ograniczonego wykorzystania (Limited Use). W szczególności:

- Picalu wykorzystuje dane wyłącznie w celu realizacji i ulepszania swojego jedynego celu: filtrowania i wyróżniania treści YouTube zgodnie z ustawionymi przez Ciebie regułami.
- Dane nie są przekazywane podmiotom trzecim, z wyjątkiem żądań do YouTube i Hugging Face niezbędnych do tego celu (Sekcja 6).
- Dane nigdy nie są sprzedawane; nigdy nie są wykorzystywane ani przekazywane na potrzeby spersonalizowanych reklam; nigdy nie są przekazywane platformom reklamowym, brokerom danych ani innym podmiotom odsprzedającym informacje; oraz nigdy nie są wykorzystywane do oceny zdolności kredytowej ani w celach pożyczkowych.
- Nie czytamy Twoich danych, z wyjątkiem raportu diagnostycznego lub innych informacji, które sam zdecydujesz się nam wysłać w celu uzyskania wsparcia (Sekcja 9).

## 13. Twoje wybory

- Wyłącz Picalu w dowolnym momencie głównym przełącznikiem.
- Użyj trybu niskiego ruchu (domyślnie włączonego) lub trybu tylko danych strony, aby ograniczyć lub zatrzymać żądania w tle Picalu do YouTube (Panel > Inteligentna AI).
- Dla każdej reguły wybierz używane powierzchnie i źródła YouTube (tytuł i kanał, kategoria, opisy i tagi, miniatury i klatki wideo, napisy i transkrypcje) oraz czy ma wstrzymywać filmy podczas odtwarzania.
- Wyłącz rozumienie Inteligentnej AI i korzystaj wyłącznie z dopasowywania słów kluczowych albo nigdy nie pobieraj pakietu modeli.
- Wyłącz logowanie diagnostyczne i wyczyść Historię aktywności oraz logi diagnostyczne (Panel > Aktywność i diagnostyka).
- Wyczyść buforowane embeddingi lub usuń pobrane pliki modeli (Panel > Inteligentna AI, Tryb zaawansowany).
- Usuń pojedyncze reguły lub wszystkie reguły (Panel > Moje tematy).
- Wyczyść lokalne preferencje motywu i języka Witryny (`picalu_site_theme` i `picalu_site_lang`) w dowolnym momencie w ustawieniach danych witryn przeglądarki.
- Odinstaluj Picalu, aby usunąć wszystko, co zapisało.

## 14. Twoje prawa

Informacje przechowywane przez rozszerzenie na Twoim urządzeniu znajdują się pod Twoją kontrolą i można je przeglądać, eksportować lub usuwać za pomocą opcji w Sekcji 13; nie możemy uzyskać do nich dostępu ani ich dla Ciebie usunąć, ponieważ ich nie posiadamy. W przypadku danych osobowych przetwarzanych w związku z Sekcjami 9 i 10 możesz mieć prawo—w zależności od miejsca zamieszkania (w tym w UE, EOG i Wielkiej Brytanii)—do dostępu do nich, ich sprostowania, usunięcia lub ograniczenia naszego przetwarzania, wniesienia sprzeciwu z przyczyn związanych z Twoją szczególną sytuacją wobec przetwarzania opartego na prawnie uzasadnionych interesach (art. 21 RODO) oraz otrzymania dostarczonych przez siebie danych w ustrukturyzowanym formacie do przeniesienia. Ponieważ nie otrzymujemy logów serwera GitHub Pages ani nie mamy do nich dostępu (Sekcja 10.1), wnioski dotyczące tych logów hostingowych należy kierować bezpośrednio do GitHub na podstawie jego Ogólnego oświadczenia o ochronie prywatności.

Aby skorzystać ze swoich praw w odniesieniu do posiadanych przez nas danych, skontaktuj się z nami pod powyższym adresem e-mail. Masz także prawo wnieść skargę do organu nadzorczego ds. ochrony danych, takiego jak włoski Garante per la protezione dei dati personali (https://www.garanteprivacy.it) lub organ właściwy dla miejsca Twojego zwykłego pobytu, miejsca pracy albo miejsca domniemanego naruszenia.

## 15. Bezpieczeństwo

Informacje przechowywane przez Picalu są chronione przez Twój profil przeglądarki i urządzenie. Każda osoba mająca dostęp do Twojego profilu przeglądarki może potencjalnie zobaczyć Twoje reguły i Historię aktywności, dlatego odpowiednio zabezpiecz swoje urządzenie i profil. Witryna jest udostępniana przez HTTPS, a wszystkie żądania sieciowe wysyłane przez rozszerzenie korzystają z HTTPS.

## 16. Dzieci

Picalu jest narzędziem ogólnego przeznaczenia i nie jest kierowane do dzieci. Nie zbieramy świadomie danych osobowych od dzieci; jeśli uważasz, że dziecko wysłało nam dane osobowe, skontaktuj się z nami, a je usuniemy. Korzystanie z samego YouTube podlega wymogom wiekowym YouTube.

## 17. Zmiany w niniejszej Polityce

Jeśli zmienimy sposób, w jaki Picalu lub Witryna przetwarzają informacje, na przykład dodając opcjonalne płatne funkcje, reklamy lub jakiekolwiek nowe połączenie sieciowe, zaktualizujemy niniejszą Politykę oraz datę „Ostatnia aktualizacja”, wyraźnie opiszemy zmianę w Picalu przed jej wejściem w życie oraz poprosimy Cię o zgodę tam, gdzie wymagają tego przepisy prawa lub zasady Chrome Web Store. Bieżąca wersja jest publikowana w repozytorium Picalu (github.com/st1vms/Picalu), w Witrynie (https://picalu.app/privacy.html) oraz podlinkowana na stronie rozszerzenia w Chrome Web Store.

## 18. Brak powiązań

Picalu jest niezależnym rozszerzeniem i nie jest powiązane z Google LLC ani YouTube, ani przez nie wspierane czy sponsorowane. YouTube jest znakiem towarowym Google LLC.
