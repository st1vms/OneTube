# Picalu-privacybeleid

**Ingangsdatum:** 18 december 2026  
**Laatst bijgewerkt:** 18 december 2026  
**Uitgever en verwerkingsverantwoordelijke:** Stefano Raneri (gevestigd in Italië)  
**Contact:** stefano.maria.salvatore@gmail.com  

## 1. Samenvatting

Dit beleid legt uit hoe Picalu—zowel de browserextensie Picalu als de website Picalu op https://picalu.app (de «Website»)—omgaat met gegevens.

Picalu is een browserextensie voor op Chromium gebaseerde browsers (Manifest V3) die YouTube-inhoud filtert, uitlicht, ontdubbelt en bewaakt volgens regels die jij instelt. De extensie verwerkt geen enkele YouTube-pagina totdat je de melding bij de eerste start accepteert door «Akkoord en doorgaan» te selecteren. De trefwoordherkenning en AI-analyse draaien op jouw apparaat. Wij beheren geen servers voor de extensie, en noch de extensie noch de Website bevat code voor statistieken, telemetrie of advertenties. Wij ontvangen nooit jouw regels, jouw activiteitsgeschiedenis of de YouTube-inhoud die Picalu analyseert, en wij verkopen of delen die gegevens niet.

Om te werken maakt de extensie verbinding met twee externe diensten: YouTube, om informatie over de video's die je ziet op te halen, en Hugging Face, uitsluitend als je ervoor kiest een Slimme AI-modelpakket te downloaden. Sectie 6 legt uit wat elk van hen ontvangt. De Website is een statische site die wordt gehost op GitHub Pages zonder cookies of tracking; Sectie 10 legt uit wat er gebeurt wanneer je deze bezoekt.

## 2. Wie verantwoordelijk is voor dit beleid

Picalu en de Website worden uitgegeven door Stefano Raneri («wij», «ons» of «onze»), gevestigd in Italië. Vragen over dit beleid of over onze omgang met gegevens kunnen worden gestuurd naar stefano.maria.salvatore@gmail.com.

Omdat de extensie Picalu jouw gegevens op je eigen apparaat verwerkt, verzamelen of bewaren wij die gegevens niet. Onder de Algemene Verordening Gegevensbescherming van de EU («AVG») treden wij alleen op als verwerkingsverantwoordelijke voor persoonsgegevens die je rechtstreeks aan ons stuurt (Sectie 9) en voor het beschikbaar stellen van de Website via onze hostingprovider (Sectie 10).

## 3. Gegevens die Picalu op jouw apparaat verwerkt

**3.1 Jouw regels en instellingen.** Onderwerplabels, trefwoorden, kanaalnamen, matchdrempels, de YouTube-oppervlakken en -bronnen die elke regel gebruikt, uitlichtkleuren, schakelaars van ingebouwde regels (zoals «Gesponsorde video's/Shorts verbergen» en «NSFW-inhoud verbergen»), voorkeuren voor Slimme AI en hardware, netwerkinstellingen (modus voor laag dataverkeer en modus voor alleen paginagegevens), interfacevoorkeuren (waaronder Licht/Donker-thema en voorkeurstaal) en een vastlegging dat en wanneer je de melding bij de eerste start hebt geaccepteerd.

**3.2 Inhoud van YouTube-pagina's en video-informatie.** Wanneer je www.youtube.com bezoekt, leest Picalu de YouTube-pagina's die je opent, inclusief de gegevens die die pagina's van YouTube ontvangen, om de weergegeven video's en Shorts te identificeren. Voor die video's verwerkt het video-ID's, titels, kanaalnamen en -links, beschrijvingen, tags, categorieën, gestructureerde informatie (zoals game, show, locatie en hoofdstukken), ondertitels en transcripten, labels voor leeftijdsbeperking en gesponsorde inhoud, en miniaturen.

**3.3 Videobeelden.** Wanneer een regel is ingesteld om overeenkomende video's tijdens het afspelen te pauzeren en te vervagen en visuele herkenning actief is, neemt Picalu met een lage frequentie verkleinde beeldframes van de video die op YouTube-weergavepagina's wordt afgespeeld (standaard 0,5 frames per seconde, aanpasbaar in Geavanceerde modus). Frames worden in het geheugen geanalyseerd en nooit opgeslagen.

**3.4 Inhoud die je aanlevert om te testen.** In de Live regel-sandbox (Geavanceerde modus) kun je een YouTube-link plakken, een titel of ondertitelfragment invoeren of een afbeeldingsbestand van je computer selecteren om je regels te testen. Picalu haalt de openbare gegevens van de gekoppelde video op bij YouTube en analyseert alles op je apparaat. Afbeeldingen die je selecteert worden nergens naartoe geüpload.

**3.5 Gegevens die Picalu afleidt.** Picalu maakt numerieke representaties («embeddings») van videoteksten, miniaturen, ondertitels, kanalen en jouw regels, samen met matchscores en -resultaten, om te bepalen wat moet worden verborgen, uitgelicht of gepauzeerd.

**3.6 Activiteitsgeschiedenis en diagnoselogs.** Elke keer dat Picalu een video verbergt, uitlicht of pauzeert, legt het lokaal een item in de activiteitsgeschiedenis vast met het video-ID, de titel, kanaalnaam, betrokken regel, het gematchte fragment en de score, zodat je kunt zien waarom er is gehandeld. Picalu houdt ook technische diagnoselogs bij, die je in Geavanceerde modus kunt bekijken. Diagnoselogging staat standaard aan en kan worden uitgeschakeld onder Dashboard > Activiteit & diagnostiek. Picalu is zo ontworpen dat cookies, authenticatieheaders, API-sleutels, ondertekende ondertitel-URL's, zoekopdrachten en andere URL-parameters, ruwe afbeeldingen of frames, embedding-vectoren en volledige beschrijvingen of transcripten naar geen van beide logs worden geschreven.

## 4. Hoe Picalu deze gegevens gebruikt

Picalu gebruikt de hierboven beschreven gegevens uitsluitend om de functies te leveren die je in de extensie ziet: video's vergelijken met jouw regels; ze verbergen, maskeren, uitlichten, ontdubbelen of pauzeren; tonen waarom een video overeenkwam; paginastatistieken weergeven; en je helpen problemen op te lossen. De gegevens worden niet gebruikt voor reclame, profilering of enig doel dat losstaat van deze functies.

## 5. Waar gegevens worden opgeslagen en hoe lang

Alles wat Picalu bewaart wordt opgeslagen in jouw browserprofiel op je apparaat:

- chrome.storage.local: jouw regels, instellingen, cumulatieve tellingen en—alleen voor Verbergen-regels waarbij je "Onthulde video's onthouden" expliciet inschakelt—de YouTube-video-ID's die je handmatig voor die regel hebt getoond (begrensd per regel en direct gewist zodra je de optie uitzet of de regel verwijdert).
- IndexedDB: gecachete embeddings voor tegengekomen video's (opgeslagen met elk video-ID tot de door jou ingestelde limiet, standaard 5.000 video's), regels, kanalen en ingebouwde AI-opstartankervectoren (lokaal bewaard voor snel herladen); activiteitsgeschiedenis (tot de door jou ingestelde limiet, standaard 1.000 items); diagnoselogs (standaard tot 4.000 items); en tijdelijke voortgangsgegevens terwijl een modelpakket wordt gedownload.
- Cache Storage: gedownloade AI-modelbestanden.
- localStorage: kleine interface-statussen, zoals je voorkeur voor Licht/Donker-thema (`ytai_ui_theme`), voorkeurstaal voor de interface (`ytai_ui_lang`) en of het handleidingpaneel is ingeklapt.

Gegevens die van YouTube worden opgehaald worden ook kortstondig in het geheugen gehouden terwijl Picalu draait. Frames en afbeeldingen worden uitsluitend in het geheugen verwerkt. Opgeslagen gegevens blijven bewaard totdat ze binnen deze limieten worden vervangen, jij ze verwijdert of je Picalu verwijdert; je browser verwijdert de opslag van de extensie wanneer je deze deïnstalleert. Omdat de embedding-cache en de activiteitsgeschiedenis video's vermelden die op je YouTube-pagina's zijn verschenen, weerspiegelen ze een deel van je YouTube-surfgedrag.

## 6. Netwerkverbindingen

**6.1 YouTube.** Om de video's die op je YouTube-pagina's verschijnen en video's die je test in de Live regel-sandbox te beoordelen, stuurt Picalu eigen verzoeken naar youtube.com en i.ytimg.com, vanuit het achtergrondproces van de extensie en vanuit de YouTube-pagina, om openbare video-informatie, ondertitels of transcripten en miniaturen op te halen. Deze verzoeken identificeren de betreffende video's. Standaard worden ze zonder je YouTube-cookies verzonden. Picalu probeert het alleen opnieuw met de YouTube-cookies van je browser wanneer YouTube een cookieloos verzoek weigert voor de ondertitels of het transcript van de video die je aan het kijken bent, of voor een door jou gestarte Live regel-sandbox-opzoeking; YouTube kan die herhaalde pogingen op dezelfde manier aan je YouTube- of Google-account koppelen als verzoeken die door de YouTube-pagina zelf worden gedaan. Miniatuurverzoeken worden altijd zonder cookies verzonden. Picalu doseert zijn verzoeken en vertraagt wanneer YouTube een snelheidslimiet aangeeft. Zodat YouTube de verzoeken uit het achtergrondproces accepteert, past Picalu een browsernetwerkregel toe die het adres van YouTube als origin en referrer instelt. Deze regel geldt alleen voor de vier YouTube-adressen die Picalu gebruikt voor video-informatie, ondertitels en transcripten; geldt alleen voor verzoeken die de extensie zelf start; wijzigt geen enkel verzoek van je YouTube-tabbladen; en wordt verwijderd terwijl Picalu is gepauzeerd, voordat je de melding bij de eerste start accepteert en in de modus voor alleen paginagegevens. Het privacybeleid van Google is van toepassing op hoe YouTube deze verzoeken verwerkt.

**6.2 Modus voor laag dataverkeer en modus voor alleen paginagegevens.** De modus voor laag dataverkeer, die standaard aanstaat, past strengere dosering en paginalimieten toe, scant 1 omslagminiatuur per video in plaats van vier frames en slaat secundaire informatie-opzoekingen voor feedkaarten over. De modus voor alleen paginagegevens, die standaard uitstaat, stopt de achtergrondverzoeken aan youtube.com voor video-informatie en ondertitels en verwijdert de in Sectie 6.1 beschreven netwerkregel, zodat Picalu vertrouwt op gegevens die al in de YouTube-pagina zijn geladen. In de modus voor alleen paginagegevens kan Picalu nog steeds miniaturen ophalen van i.ytimg.com, ondertitels opvragen voor de video die je bekijkt vanuit de YouTube-pagina en door jou gestarte Live regel-sandbox-opzoekingen uitvoeren. Je kunt beide modi wijzigen onder Dashboard > Slimme AI.

**6.3 Hugging Face (Chrome Web Store-versie, alleen als jij kiest).** Als je klikt om een Slimme AI-modelpakket te downloaden (EmbeddingGemma-300M en/of SigLIP 2 Base), downloadt Picalu openbare modelbestanden rechtstreeks van Hugging Face (huggingface.co en subdomeinen van huggingface.co en hf.co). Zoals bij elke website ontvangt Hugging Face je IP-adres en standaard browseraanvraaginformatie. Het ontvangt niet jouw regels, jouw YouTube-informatie of jouw activiteit. Het eigen privacybeleid van Hugging Face is van toepassing op die informatie. Na het downloaden draait Slimme AI op jouw apparaat. Versies van Picalu die zijn gebouwd met de modellen inbegrepen («gebundelde» builds) maken geen verbinding met Hugging Face.

**6.4 Geen andere verbindingen.** Picalu maakt geen verbinding met enige door ons beheerde server en maakt geen gebruik van diensten voor statistieken, telemetrie, crashrapportage of advertenties. Alle netwerkverzoeken gebruiken HTTPS.

## 7. Delen van gegevens

Wij verkopen, verhuren of delen jouw gegevens niet, en Picalu draagt ze aan niemand over behalve via de in Sectie 6 beschreven verzoeken aan YouTube en Hugging Face. Gegevens verlaten je apparaat alleen als jij ze exporteert en ervoor kiest ze te delen.

## 8. Exports die jij maakt

Je kunt je regels exporteren als JSON-bestand (Dashboard > Mijn onderwerpen) en, in Geavanceerde modus, een diagnoserapport exporteren of kopiëren (Dashboard > Activiteit & diagnostiek). Er wordt alleen een bestand aangemaakt wanneer je op Exporteren of Kopiëren klikt, en er wordt niets automatisch ergens naartoe gestuurd.

Een diagnoserapport bevat technische informatie, waaronder de Picalu-versie en build, browser- en besturingssysteemgegevens, processor-, geheugen- en grafische mogelijkheden, AI-model- en cachestatus, instellingen, tijden, scores en foutmeldingen. Standaard worden video-ID's, titels, kanaalnamen en -handles, gematchte fragmenten en jouw regelnamen en trefwoorden vervangen door eenrichtingspseudoniemen die voor die export worden gegenereerd (zoals vid_*, chan_*, rule_* en kw_*). Als je «Gevoelige gegevens opnemen» aanvinkt, bevat het rapport die gegevens ongecensureerd; deze optie staat standaard uit en wordt gereset wanneer je de pagina verlaat. Controleer elk rapport voordat je het deelt, en plaats ongecensureerde rapporten niet op openbare plekken zoals openbare GitHub-issues.

## 9. Gegevens die je rechtstreeks naar ons stuurt

Als je contact met ons opneemt per e-mail, een probleem meldt op GitHub of contact zoekt via onze Discord-community, ontvangen wij de gegevens die jij ervoor kiest te sturen, zoals je e-mailadres, GitHub- of Discord-gebruikersnaam, je bericht en eventuele bijgevoegde diagnoserapporten of bestanden. Het verstrekken van deze gegevens is vrijwillig, al zijn je contactgegevens en de inhoud van je bericht nodig om te kunnen antwoorden of je verzoek te onderzoeken.

Wij gebruiken deze gegevens alleen om op jou te reageren, het gemelde probleem te onderzoeken en op te lossen en de betrouwbaarheid van Picalu te verbeteren. Onze rechtsgrondslag onder de AVG is ons gerechtvaardigd belang bij het ondersteunen van Picalu en het beantwoorden van je vraag, of het nemen van maatregelen op jouw verzoek vóór het sluiten of uitvoeren van een overeenkomst (artikel 6, lid 1, onder f en artikel 6, lid 1, onder b van de AVG). Wij lezen een diagnoserapport alleen wanneer je het voor dit doel naar ons stuurt, en wij gebruiken persoonsgegevens die je ons stuurt niet voor geautomatiseerde besluitvorming of profilering in de zin van artikel 22 AVG.

Support-e-mails naar stefano.maria.salvatore@gmail.com worden verwerkt via de Gmail-dienst van Google LLC, die optreedt als onze e-mailhostingprovider. Wij bewaren directe e-mailcorrespondentie slechts zo lang als nodig is om je verzoek en eventuele vervolgvragen af te handelen—waarbij afgehandelde support-e-mails doorgaans binnen 12 maanden worden verwijderd—tenzij een langere termijn vereist is om rechtsvorderingen in te stellen, uit te oefenen of te onderbouwen.

Inhoud die je plaatst in openbare GitHub-issues of op community-kanalen van Discord is zichtbaar voor andere gebruikers en valt tevens onder GitHub's Algemene Privacyverklaring (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) of het Privacybeleid van Discord (https://discord.com/privacy), voor zover van toepassing. Plaats geen ongecensureerde diagnoserapporten of privégegevens in openbare GitHub-issues of community-kanalen op Discord.

## 10. De Picalu-website (picalu.app)

**10.1 Hosting en serverlogs.** De Website op https://picalu.app is een statische site die rechtstreeks wordt gehost op GitHub Pages, een hostingdienst van GitHub, Inc. (Verenigde Staten), zonder een apart CDN of proxy dat door ons wordt beheerd. Wanneer je de Website bezoekt, maakt je browser rechtstreeks verbinding met GitHub Pages, dat je IP-adres en standaard HTTP-aanvraagmetadata (zoals het opgevraagde pad, datum en tijd, referrer-URL en browser user-agent) ontvangt en tijdelijk kan loggen om de pagina's te leveren, misbruik te voorkomen en de veiligheid en betrouwbaarheid van de hostingdienst te handhaven. Wij ontvangen deze serverlogs niet en hebben er geen toegang tot. Het beschikbaar stellen van de Website via GitHub Pages is gebaseerd op ons gerechtvaardigd belang om projectdocumentatie en downloadlinks veilig en betrouwbaar aan te bieden (artikel 6, lid 1, onder f AVG). De verwerking van hostinglogs door GitHub wordt nader beschreven in GitHub's Algemene Privacyverklaring (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Geen cookies, trackers of assets van derden.** De Website plaatst geen cookies en gebruikt geen statistieken, telemetrie, advertentiescripts, trackingpixels, externe embeds of externe lettertype-/asset-CDN's. De interactieve simulator op de Website draait volledig in je browser met ingebouwde voorbeeldgegevens en stuurt geen gegevens ergens naartoe.

**10.3 Lokale thema- en taalvoorkeuren.** Als je op de Website schakelt tussen Donkere en Lichte modus of een weergavetaal selecteert, worden je keuzes opgeslagen in de `localStorage` van je browser onder de sleutels `picalu_site_theme` en `picalu_site_lang` zodat de site je voorkeursweergave en taal onthoudt tussen bezoeken (een eenmalige sluiting van de taalsuggestie wordt alleen bewaard in `sessionStorage` voor je huidige tabblad). Deze opslag is strikt functioneel, verlaat nooit je apparaat, wordt niet gebruikt voor tracking en kan op elk moment worden gewist via de sitegegevensinstellingen van je browser.

**10.4 Externe links.** De Website linkt naar externe diensten zoals GitHub, Discord, de Chrome Web Store en Google's Gemma-voorwaarden. Zodra je een externe link volgt, is het privacybeleid van die externe dienst van toepassing op je bezoek.

## 11. Internationale gegevensdoorgiften

GitHub, Inc. (dat GitHub Pages en GitHub Issues beheert), Google LLC (dat Gmail beheert) en Discord Inc. (als je contact opneemt via Discord) zijn gevestigd in de Verenigde Staten. Wanneer je de Website bezoekt of ons vragen stuurt via deze kanalen zoals beschreven in Secties 9 en 10, kunnen persoonsgegevens dienovereenkomstig worden doorgegeven aan en verwerkt in landen buiten de Europese Economische Ruimte («EER») en het Verenigd Koninkrijk.

Deze dienstverleners baseren zich op erkende doorgiftewaarborgen onder Hoofdstuk V van de AVG, waaronder certificering onder het EU-VS Data Privacy Framework (en de Britse uitbreiding daarop, waar van toepassing) en/of de standaardcontractbepalingen van de Europese Commissie. Nadere details zijn beschikbaar in de privacydocumentatie van elke aanbieder:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (optionele Slimme AI-modeldownloads in de extensie): https://huggingface.co/privacy

## 12. Gebruikersgegevensbeleid van de Chrome Web Store

Het gebruik van informatie die via Google API's wordt ontvangen voldoet aan de Chrome Web Store User Data Policy, met inbegrip van de vereisten voor beperkt gebruik (Limited Use). In het bijzonder:

- Picalu gebruikt gegevens uitsluitend om zijn enige doel te leveren en te verbeteren: YouTube-inhoud filteren en uitlichten volgens de regels die jij instelt.
- Gegevens worden niet overgedragen aan derden, met uitzondering van de verzoeken aan YouTube en Hugging Face die nodig zijn voor dat doel (Sectie 6).
- Gegevens worden nooit verkocht; nooit gebruikt of overgedragen voor gepersonaliseerde advertenties; nooit overgedragen aan advertentieplatformen, gegevenshandelaren of andere informatieverkopers; en nooit gebruikt om kredietwaardigheid te bepalen of voor kredietverleningsdoeleinden.
- Wij lezen jouw gegevens niet, behalve een diagnoserapport of andere informatie die jij ervoor kiest aan ons te sturen voor ondersteuning (Sectie 9).

## 13. Jouw keuzes

- Schakel Picalu op elk moment uit met de hoofdschakelaar.
- Gebruik de modus voor laag dataverkeer (standaard aan) of de modus voor alleen paginagegevens om Picalu's achtergrondverzoeken aan YouTube te verminderen of te stoppen (Dashboard > Slimme AI).
- Kies voor elke regel de gebruikte YouTube-oppervlakken en -bronnen (titel en kanaal, categorie, beschrijvingen en tags, miniaturen en videobeelden, ondertitels en transcripten) en of video's tijdens het afspelen worden gepauzeerd.
- Schakel Slimme AI-begrip uit en gebruik alleen trefwoordherkenning, of download nooit een modelpakket.
- Schakel diagnoselogging uit en wis activiteitsgeschiedenis en diagnoselogs (Dashboard > Activiteit & diagnostiek).
- Wis gecachete embeddings of verwijder gedownloade modelbestanden (Dashboard > Slimme AI, Geavanceerde modus).
- Verwijder individuele regels of alle regels (Dashboard > Mijn onderwerpen).
- Wis de lokale thema- en taalvoorkeuren van de Website (`picalu_site_theme` en `picalu_site_lang`) op elk moment via de sitegegevensinstellingen van je browser.
- Verwijder Picalu om alles wat de extensie heeft opgeslagen te wissen.

## 14. Jouw rechten

Informatie die door de extensie op jouw apparaat is opgeslagen staat onder jouw controle en kan worden bekeken, geëxporteerd of verwijderd met de opties in Sectie 13; wij kunnen deze niet voor je inzien of verwijderen omdat wij deze niet hebben. Voor persoonsgegevens die worden verwerkt in verband met Secties 9 en 10 heb je, afhankelijk van waar je woont (waaronder in de EU, de EER en het VK), mogelijk het recht om deze in te zien, te corrigeren, te verwijderen of ons gebruik ervan te beperken, bezwaar te maken op gronden die verband houden met jouw specifieke situatie tegen verwerking op basis van gerechtvaardigde belangen (artikel 21 AVG), en door jou verstrekte gegevens in een overdraagbaar formaat te ontvangen. Omdat wij geen serverlogs van GitHub Pages ontvangen of kunnen inzien (Sectie 10.1), moeten verzoeken met betrekking tot die hostinglogs rechtstreeks worden gericht aan GitHub onder zijn Algemene Privacyverklaring.

Neem contact met ons op via het bovenstaande e-mailadres om je rechten uit te oefenen met betrekking tot gegevens die wij bewaren. Je hebt ook het recht een klacht in te dienen bij een toezichthoudende autoriteit voor gegevensbescherming, zoals de Italiaanse Garante per la protezione dei dati personali (https://www.garanteprivacy.it) of de autoriteit waar je gewoonlijk verblijft, werkt of waar een vermeende inbreuk heeft plaatsgevonden.

## 15. Beveiliging

De door Picalu opgeslagen informatie wordt beschermd door jouw browserprofiel en apparaat. Iedereen met toegang tot jouw browserprofiel kan mogelijk je regels en activiteitsgeschiedenis zien, dus bescherm je apparaat en profiel dienovereenkomstig. De Website wordt aangeboden via HTTPS en alle netwerkverzoeken van de extensie gebruiken HTTPS.

## 16. Kinderen

Picalu is een hulpmiddel voor een algemeen publiek en is niet gericht op kinderen. Wij ontvangen niet bewust persoonsgegevens van kinderen; als je denkt dat een kind ons persoonsgegevens heeft gestuurd, neem dan contact met ons op zodat wij deze kunnen verwijderen. Het gebruik van YouTube zelf blijft onderworpen aan de leeftijdsvereisten van YouTube.

## 17. Wijzigingen in dit beleid

Als wij wijzigen hoe Picalu of de Website met informatie omgaat, bijvoorbeeld door het toevoegen van optionele betaalde functies, advertenties of een nieuwe netwerkverbinding, werken wij dit beleid en de datum «Laatst bijgewerkt» bij, beschrijven wij de wijziging duidelijk in Picalu voordat deze van kracht wordt en vragen wij om jouw toestemming waar de wet of het Chrome Web Store-beleid dat vereist. De actuele versie is gepubliceerd in de Picalu-repository (github.com/st1vms/Picalu), op de Website (https://picalu.app/privacy.html) en gelinkt vanuit de Chrome Web Store-vermelding.

## 18. Geen affiliatie

Picalu is een onafhankelijke extensie en is niet gelieerd aan, onderschreven door of gesponsord door Google LLC of YouTube. YouTube is een handelsmerk van Google LLC.
