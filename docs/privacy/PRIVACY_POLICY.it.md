# Informativa sulla privacy di Picalu

**Data di efficacia:** 18 dicembre 2026  
**Ultimo aggiornamento:** 18 dicembre 2026  
**Editore e titolare del trattamento:** Stefano Raneri (stabilito in Italia)  
**Contatto:** stefano.maria.salvatore@gmail.com  

## 1. Riepilogo

La presente Informativa spiega come Picalu—sia l'estensione del browser Picalu sia il sito web Picalu all'indirizzo https://picalu.app (il «Sito web»)—gestisce le informazioni.

Picalu è un'estensione per browser basati su Chromium (Manifest V3) che filtra, evidenzia, deduplica e monitora i contenuti di YouTube in base alle regole impostate dall'utente. Non elabora alcuna pagina YouTube finché non si accetta l'avviso al primo avvio selezionando «Accetta e continua». La corrispondenza delle parole chiave e l'analisi IA vengono eseguite sul dispositivo dell'utente. Non gestiamo server per l'estensione e né l'estensione né il Sito web contengono codice di analisi, telemetria o pubblicità. Non riceviamo mai le regole, la cronologia delle attività o i contenuti YouTube analizzati da Picalu, e non vendiamo né condividiamo tali informazioni.

Per funzionare, l'estensione si connette a due servizi esterni: YouTube, per recuperare informazioni sui video visualizzati, e Hugging Face, solo se si sceglie di scaricare un pacchetto di modelli IA Smart. La Sezione 6 spiega cosa riceve ciascuno di essi. Il Sito web è un sito statico ospitato su GitHub Pages senza cookie né tracciamento; la Sezione 10 spiega cosa accade durante la visita.

## 2. Chi è responsabile della presente Informativa

Picalu e il Sito web sono pubblicati da Stefano Raneri («noi», «ci» o «nostro»), stabilito in Italia. Eventuali domande sulla presente Informativa o sulle nostre prassi in materia di dati possono essere inviate a stefano.maria.salvatore@gmail.com.

Poiché l'estensione Picalu elabora le informazioni sul dispositivo stesso dell'utente, non raccogliamo né conserviamo tali informazioni. Ai sensi del Regolamento Generale sulla Protezione dei Dati dell'UE («GDPR»), agiamo in qualità di titolare del trattamento esclusivamente per i dati personali inviatici direttamente (Sezione 9) e per la messa a disposizione del Sito web tramite il nostro fornitore di hosting (Sezione 10).

## 3. Informazioni elaborate da Picalu sul dispositivo

**3.1 Regole e impostazioni dell'utente.** Etichette degli argomenti, parole chiave, nomi di canali, soglie di corrispondenza, superfici e fonti YouTube utilizzate da ciascuna regola, colori di evidenziazione, interruttori delle regole integrate (come «Nascondi video/Shorts sponsorizzati» e «Nascondi contenuti NSFW»), preferenze IA Smart e hardware, impostazioni di rete (modalità traffico ridotto e modalità solo dati della pagina), preferenze dell'interfaccia (inclusi tema Chiaro/Scuro e preferenza della lingua) e registrazione dell'accettazione dell'avviso iniziale e della relativa data.

**3.2 Contenuti delle pagine YouTube e informazioni sui video.** Quando si naviga su www.youtube.com, Picalu legge le pagine YouTube aperte, compresi i dati ricevuti da tali pagine da YouTube, per identificare i video e gli Shorts mostrati. Per tali video elabora ID video, titoli, nomi e link dei canali, descrizioni, tag, categorie, informazioni strutturate (come gioco, serie, luogo e capitoli), sottotitoli e trascrizioni, etichette di limite di età e contenuto sponsorizzato, nonché miniature.

**3.3 Fotogrammi video.** Quando una regola è impostata per mettere in pausa e sfocare i video corrispondenti durante la riproduzione ed è attiva la corrispondenza visiva, Picalu campiona fotogrammi ridimensionati dal video riprodotto sulle pagine di visualizzazione di YouTube a bassa frequenza (0,5 fotogrammi al secondo per impostazione predefinita, regolabile in Modalità avanzata). I fotogrammi sono analizzati in memoria e non vengono mai salvati.

**3.4 Contenuti forniti dall'utente per i test.** Nella Sandbox regole in tempo reale (Modalità avanzata), è possibile incollare un link YouTube, inserire un titolo o un estratto di sottotitoli o selezionare un file immagine dal computer per testare le proprie regole. Picalu recupera le informazioni pubbliche del video collegato da YouTube e analizza tutto sul dispositivo. Le immagini selezionate non vengono caricate da nessuna parte.

**3.5 Informazioni derivate da Picalu.** Picalu crea rappresentazioni numeriche («embedding») di testi video, miniature, sottotitoli, canali e regole dell'utente, insieme a punteggi e risultati di corrispondenza, per decidere cosa nascondere, evidenziare o mettere in pausa.

**3.6 Cronologia delle attività e log diagnostici.** Ogni volta che Picalu nasconde, evidenzia o mette in pausa un video, registra una voce locale nella Cronologia attività con ID video, titolo, nome del canale, regola coinvolta, estratto corrispondente e punteggio, così da poter verificare il motivo dell'azione. Picalu conserva anche log diagnostici tecnici, consultabili in Modalità avanzata. La registrazione diagnostica è attiva per impostazione predefinita e può essere disattivata in Dashboard > Attività e diagnostica. Picalu è progettato in modo che cookie, header di autenticazione, chiavi API, URL firmati dei sottotitoli, query di ricerca e altri parametri URL, immagini o fotogrammi grezzi, vettori di embedding e descrizioni o trascrizioni complete non vengano scritti in nessuno dei due registri.

## 4. Come Picalu utilizza queste informazioni

Picalu utilizza le informazioni sopra descritte esclusivamente per fornire le funzionalità visibili nell'estensione: confrontare i video con le regole impostate; nascondere, coprire, evidenziare, deduplicare o mettere in pausa i contenuti; mostrare perché un video ha corrisposto; visualizzare statistiche di pagina; e aiutare l'utente nella risoluzione dei problemi. Non vengono utilizzate per pubblicità, profilazione o scopi estranei a queste funzionalità.

## 5. Dove vengono conservate le informazioni e per quanto tempo

Tutto ciò che Picalu conserva è archiviato nel profilo del browser sul dispositivo dell'utente:

- chrome.storage.local: regole, impostazioni, conteggi cumulativi e—solo per le regole Nascondi in cui attivi esplicitamente «Memorizza video rivelati»—gli ID dei video YouTube rivelati manualmente per quella regola (limitati per regola e cancellati subito quando disattivi l'opzione o elimini la regola).
- IndexedDB: embedding memorizzati nella cache per i video incontrati (salvati con ciascun ID video fino al limite impostato, 5.000 video per impostazione predefinita), regole, canali e vettori di ancoraggio integrati di avvio IA (mantenuti localmente per ricaricamenti rapidi); Cronologia attività (fino al limite impostato, 1.000 voci per impostazione predefinita); log diagnostici (fino a 4.000 voci per impostazione predefinita); e dati temporanei di avanzamento durante il download di un pacchetto modello.
- Cache Storage: file dei modelli IA scaricati.
- localStorage: stato minore dell'interfaccia, come la preferenza del tema Chiaro/Scuro (`ytai_ui_theme`), la preferenza della lingua dell'interfaccia (`ytai_ui_lang`) e l'eventuale compressione del pannello Guida.

Le informazioni recuperate da YouTube sono inoltre mantenute brevemente in memoria mentre Picalu è in esecuzione. Fotogrammi e immagini sono elaborati esclusivamente in memoria. Le informazioni archiviate restano salvate finché non vengono sostituite secondo i limiti sopra indicati, eliminate dall'utente o fino alla disinstallazione di Picalu; il browser rimuove lo spazio di archiviazione dell'estensione al momento della disinstallazione. Poiché la cache degli embedding e la Cronologia attività elencano video comparsi sulle pagine YouTube visitate, riflettono parte della navigazione su YouTube.

## 6. Connessioni di rete

**6.1 YouTube.** Per valutare i video che appaiono sulle pagine YouTube e i video testati nella Sandbox regole in tempo reale, Picalu invia proprie richieste a youtube.com e i.ytimg.com, dal processo in background dell'estensione e dall'interno della pagina YouTube, per recuperare informazioni pubbliche sui video, sottotitoli o trascrizioni e miniature. Tali richieste identificano i video interessati. Per impostazione predefinita vengono inviate senza i cookie di YouTube. Picalu riprova con i cookie di YouTube del browser solo quando YouTube rifiuta una richiesta priva di cookie per i sottotitoli o la trascrizione del video in riproduzione, oppure per una ricerca nella Sandbox regole in tempo reale avviata dall'utente; YouTube può associare tali nuovi tentativi all'account YouTube o Google allo stesso modo delle richieste effettuate dalla pagina YouTube stessa. Le richieste delle miniature sono sempre inviate senza cookie. Picalu scandisce le proprie richieste e rallenta automaticamente quando YouTube segnala un limite di frequenza. Affinché YouTube accetti le richieste inviate dal processo in background, Picalu applica una regola di rete del browser che imposta l'indirizzo di YouTube come origin e referrer. La regola copre solo i quattro indirizzi YouTube usati da Picalu per informazioni video, sottotitoli e trascrizioni; si applica solo alle richieste avviate dall'estensione stessa; non modifica alcuna richiesta delle schede YouTube; e viene rimossa mentre Picalu è in pausa, prima che l'utente accetti l'avviso al primo avvio e in modalità solo dati della pagina. L'Informativa sulla privacy di Google regola il modo in cui YouTube tratta tali richieste.

**6.2 Modalità traffico ridotto e modalità solo dati della pagina.** La modalità traffico ridotto, attiva per impostazione predefinita, applica ritmi e limiti per pagina più rigidi, analizza 1 miniatura di copertina per video invece di quattro fotogrammi ed evita richieste secondarie di informazioni sulle schede del feed. La modalità solo dati della pagina, disattiva per impostazione predefinita, interrompe le richieste in background a youtube.com per informazioni video e sottotitoli e rimuove la regola di rete descritta nella Sezione 6.1, così che Picalu si affidi alle informazioni già caricate nella pagina YouTube. In modalità solo dati della pagina, Picalu può comunque recuperare miniature da i.ytimg.com, richiedere i sottotitoli per il video in riproduzione dall'interno della pagina YouTube ed eseguire ricerche nella Sandbox regole in tempo reale avviate dall'utente. Entrambe le modalità possono essere modificate in Dashboard > IA Smart.

**6.3 Hugging Face (versione Chrome Web Store, solo su scelta dell'utente).** Se si clicca per scaricare un pacchetto di modelli IA Smart (EmbeddingGemma-300M e/o SigLIP 2 Base), Picalu scarica i file pubblici dei modelli direttamente da Hugging Face (huggingface.co e sottodomini di huggingface.co e hf.co). Come per qualsiasi sito web, Hugging Face riceve l'indirizzo IP dell'utente e le informazioni standard delle richieste del browser. Non riceve le regole, le informazioni YouTube né l'attività dell'utente. Tali informazioni sono disciplinate dall'informativa sulla privacy di Hugging Face. Dopo il download, l'IA Smart funziona sul dispositivo. Le versioni di Picalu compilate con i modelli già inclusi (build «complete» o «bundled») non si connettono a Hugging Face.

**6.4 Nessun'altra connessione.** Picalu non si connette ad alcun server da noi gestito e non utilizza servizi di analisi, telemetria, segnalazione arresti anomali o pubblicità. Tutte le richieste di rete utilizzano HTTPS.

## 7. Condivisione delle informazioni

Non vendiamo, affittiamo né condividiamo le informazioni dell'utente e Picalu non le trasferisce ad alcun soggetto al di fuori delle richieste verso YouTube e Hugging Face descritte nella Sezione 6. Le informazioni lasciano il dispositivo solo se l'utente le esporta e sceglie di condividerle.

## 8. Esportazioni create dall'utente

È possibile esportare le proprie regole come file JSON (Dashboard > I miei argomenti) e, in Modalità avanzata, esportare o copiare un report diagnostico (Dashboard > Attività e diagnostica). Un file viene creato solo quando si clicca su Esporta o Copia e nulla viene inviato automaticamente altrove.

Un report diagnostico contiene informazioni tecniche, tra cui versione e build di Picalu, dettagli di browser e sistema operativo, capacità di processore, memoria e grafica, stato dei modelli IA e della cache, impostazioni, tempi, punteggi e messaggi di errore. Per impostazione predefinita, ID video, titoli, nomi e handle dei canali, estratti corrispondenti e nomi e parole chiave delle regole vengono sostituiti con pseudonimi unidirezionali generati per quella esportazione (come vid_*, chan_*, rule_* e kw_*). Se si seleziona «Includi dati sensibili», il report include tali dettagli in chiaro; questa opzione è disattiva per impostazione predefinita e si azzera quando si lascia la pagina. Controllare attentamente ogni report prima di condividerlo e non pubblicare report non oscurati in spazi pubblici come le issue pubbliche di GitHub.

## 9. Informazioni inviateci direttamente

Se l'utente ci contatta via email, segnala un problema su GitHub o ci scrive tramite la nostra community Discord, riceviamo le informazioni che sceglie di inviare, quali l'indirizzo email, il nome utente GitHub o Discord, il messaggio ed eventuali report diagnostici o file allegati. Il conferimento di tali informazioni è facoltativo, sebbene i recapiti e il contenuto del messaggio siano necessari per poter rispondere o esaminare la richiesta.

Utilizziamo tali informazioni esclusivamente per rispondere all'utente, esaminare e risolvere il problema segnalato e migliorare l'affidabilità di Picalu. La nostra base giuridica ai sensi del GDPR è il nostro legittimo interesse a supportare Picalu e rispondere alle richieste ricevute, ovvero l'esecuzione di misure precontrattuali adottate su richiesta dell'utente o di un contratto (articolo 6, paragrafo 1, lettere f e b, del GDPR). Leggiamo un report diagnostico solo quando ci viene inviato a tale scopo e non utilizziamo i dati personali ricevuti per processi decisionali automatizzati o profilazione ai sensi dell'articolo 22 del GDPR.

Le email di supporto inviate a stefano.maria.salvatore@gmail.com sono trattate tramite il servizio Gmail di Google LLC, che funge da nostro fornitore di hosting email. Conserviamo la corrispondenza email diretta solo per il tempo necessario a gestire la richiesta e gli eventuali seguiti—eliminando di norma le email di supporto risolte entro 12 mesi—salvo che un periodo più lungo sia necessario per accertare, esercitare o difendere un diritto in sede giudiziaria.

I contenuti pubblicati nelle issue pubbliche di GitHub o nei canali della community Discord sono visibili ad altri utenti e sono disciplinati anche dalla Dichiarazione sulla privacy generale di GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) o dall'Informativa sulla privacy di Discord (https://discord.com/privacy), a seconda dei casi. Si prega di non pubblicare report diagnostici non oscurati o informazioni private in issue pubbliche di GitHub o canali della community Discord.

## 10. Il sito web di Picalu (picalu.app)

**10.1 Hosting e log del server.** Il Sito web all'indirizzo https://picalu.app è un sito statico ospitato direttamente su GitHub Pages, un servizio di hosting gestito da GitHub, Inc. (Stati Uniti), senza alcun CDN o proxy separato gestito da noi. Quando si visita il Sito web, il browser si connette direttamente a GitHub Pages, che riceve e può registrare temporaneamente l'indirizzo IP dell'utente e i metadati standard delle richieste HTTP (come percorso richiesto, data e ora, URL referrer e user agent del browser) al fine di erogare le pagine, prevenire abusi e mantenere la sicurezza e l'affidabilità del servizio di hosting. Non riceviamo né abbiamo accesso a tali log del server. La messa a disposizione del Sito web tramite GitHub Pages si basa sul nostro legittimo interesse a fornire documentazione di progetto e link per il download in modo sicuro e affidabile (articolo 6, paragrafo 1, lettera f, del GDPR). Il trattamento dei log di hosting da parte di GitHub è descritto in dettaglio nella Dichiarazione sulla privacy generale di GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Nessun cookie, tracciatore o risorsa di terze parti.** Il Sito web non imposta alcun cookie e non utilizza analisi, telemetria, script pubblicitari, pixel di tracciamento, incorporamenti esterni né CDN remoti per font o risorse. Il simulatore interattivo sul Sito web funziona interamente nel browser utilizzando dati di esempio integrati e non invia alcuna informazione altrove.

**10.3 Preferenze locali di tema e lingua.** Se si alterna tra modalità Scura e Chiara o si seleziona una lingua di visualizzazione sul Sito web, le scelte vengono salvate nel `localStorage` del browser sotto le chiavi `picalu_site_theme` e `picalu_site_lang` in modo che il sito ricordi aspetto e lingua preferiti tra una visita e l'altra (l'eventuale chiusura del suggerimento linguistico viene conservata solo nel `sessionStorage` della scheda corrente). Questa archiviazione è strettamente funzionale, non lascia mai il dispositivo, non viene usata per il tracciamento e può essere cancellata in qualsiasi momento dalle impostazioni dei dati dei siti del browser.

**10.4 Link esterni.** Il Sito web contiene collegamenti a servizi esterni come GitHub, Discord, il Chrome Web Store e i termini Gemma di Google. Una volta seguito un link esterno, la visita è regolata dall'informativa sulla privacy di tale servizio terzo.

## 11. Trasferimenti internazionali di dati

GitHub, Inc. (che gestisce GitHub Pages e GitHub Issues), Google LLC (che gestisce Gmail) e Discord Inc. (se si contatta tramite Discord) hanno sede negli Stati Uniti. Di conseguenza, quando si visita il Sito web o ci si inviano richieste tramite tali canali come descritto nelle Sezioni 9 e 10, i dati personali possono essere trasferiti e trattati in paesi al di fuori dello Spazio Economico Europeo («SEE») e del Regno Unito.

Tali fornitori di servizi si avvalgono di garanzie di trasferimento riconosciute ai sensi del Capo V del GDPR, inclusa la certificazione nell'ambito dell'EU–US Data Privacy Framework (e della relativa estensione per il Regno Unito, ove applicabile) e/o delle Clausole Contrattuali Tipo della Commissione Europea. Ulteriori dettagli sono disponibili nella documentazione sulla privacy di ciascun fornitore:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (download opzionali dei modelli IA Smart nell'estensione): https://huggingface.co/privacy

## 12. Norme sui dati utente del Chrome Web Store

L'utilizzo delle informazioni ricevute dalle API di Google aderisce alla Chrome Web Store User Data Policy, inclusi i requisiti di uso limitato (Limited Use). In particolare:

- Picalu utilizza i dati esclusivamente per fornire e migliorare il suo unico scopo: filtrare ed evidenziare i contenuti di YouTube in base alle regole impostate dall'utente.
- I dati non vengono trasferiti a terze parti, ad eccezione delle richieste a YouTube e Hugging Face necessarie a tale scopo (Sezione 6).
- I dati non vengono mai venduti; mai utilizzati o trasferiti per pubblicità personalizzata; mai trasferiti a piattaforme pubblicitarie, broker di dati o altri rivenditori di informazioni; e mai utilizzati per valutare l'affidabilità creditizia o per finalità di prestito.
- Non leggiamo i dati dell'utente, fatta eccezione per un report diagnostico o altre informazioni che l'utente scelga di inviarci per ricevere supporto (Sezione 9).

## 13. Le scelte dell'utente

- Disattivare Picalu in qualsiasi momento tramite il suo interruttore principale.
- Utilizzare la modalità traffico ridotto (attiva per impostazione predefinita) o la modalità solo dati della pagina per ridurre o fermare le richieste in background di Picalu verso YouTube (Dashboard > IA Smart).
- Scegliere, per ciascuna regola, le superfici e le fonti YouTube utilizzate (titolo e canale, categoria, descrizioni e tag, miniature e fotogrammi video, sottotitoli e trascrizioni) e se mettere in pausa i video durante la riproduzione.
- Disattivare la comprensione IA Smart e usare solo la corrispondenza per parole chiave, oppure non scaricare alcun pacchetto di modelli.
- Disattivare la registrazione diagnostica e cancellare la Cronologia attività e i log diagnostici (Dashboard > Attività e diagnostica).
- Svuotare gli embedding memorizzati nella cache o eliminare i file dei modelli scaricati (Dashboard > IA Smart, Modalità avanzata).
- Eliminare singole regole o tutte le regole (Dashboard > I miei argomenti).
- Cancellare in qualsiasi momento le preferenze locali di tema e lingua del Sito web (`picalu_site_theme` e `picalu_site_lang`) tramite le impostazioni dei dati dei siti del browser.
- Disinstallare Picalu per rimuovere tutto ciò che ha memorizzato.

## 14. I diritti dell'utente

Le informazioni archiviate dall'estensione sul dispositivo dell'utente sono sotto il controllo dell'utente e possono essere visualizzate, esportate o eliminate tramite le opzioni della Sezione 13; non possiamo accedervi né eliminarle per conto dell'utente perché non le possediamo. Per i dati personali trattati in relazione alle Sezioni 9 e 10, l'utente può avere il diritto, a seconda del luogo di residenza (inclusi UE, SEE e Regno Unito), di accedere, rettificare, cancellare o limitare il nostro trattamento, di opporsi per motivi connessi alla propria situazione particolare al trattamento basato su legittimi interessi (articolo 21 del GDPR) e di ricevere in formato portabile i dati forniti. Poiché non riceviamo né abbiamo accesso ai log del server di GitHub Pages (Sezione 10.1), le richieste relative a tali log di hosting vanno rivolte direttamente a GitHub ai sensi della sua Dichiarazione sulla privacy generale.

Per esercitare i propri diritti in relazione ai dati da noi detenuti, contattarci all'indirizzo email indicato sopra. L'utente ha inoltre il diritto di proporre reclamo a un'autorità di controllo per la protezione dei dati, quale il Garante per la protezione dei dati personali in Italia (https://www.garanteprivacy.it) o l'autorità del luogo in cui risiede abitualmente, lavora o in cui si è verificata la presunta violazione.

## 15. Sicurezza

Le informazioni archiviate da Picalu sono protette dal profilo del browser e dal dispositivo dell'utente. Chiunque abbia accesso al profilo del browser potrebbe vedere regole e Cronologia attività, pertanto si raccomanda di proteggere adeguatamente dispositivo e profilo. Il Sito web è servito tramite HTTPS e tutte le richieste di rete effettuate dall'estensione utilizzano HTTPS.

## 16. Minori

Picalu è uno strumento rivolto a un pubblico generico e non è destinato ai minori. Non raccogliamo consapevolmente dati personali da minori; se si ritiene che un minore ci abbia inviato dati personali, contattarci e provvederemo a eliminarli. L'utilizzo di YouTube stesso resta soggetto ai requisiti di età di YouTube.

## 17. Modifiche alla presente Informativa

Se modificheremo il modo in cui Picalu o il Sito web gestiscono le informazioni, ad esempio aggiungendo funzionalità a pagamento opzionali, pubblicità o qualsiasi nuova connessione di rete, aggiorneremo la presente Informativa e la data di «Ultimo aggiornamento», descriveremo la modifica in modo ben visibile all'interno di Picalu prima che entri in vigore e richiederemo il consenso dell'utente ove previsto dalla legge o dalle norme del Chrome Web Store. La versione aggiornata è pubblicata nel repository di Picalu (github.com/st1vms/Picalu), sul Sito web (https://picalu.app/privacy.html) e collegata nella scheda del Chrome Web Store.

## 18. Assenza di affiliazione

Picalu è un'estensione indipendente e non è affiliata, approvata o sponsorizzata da Google LLC o YouTube. YouTube è un marchio di Google LLC.
