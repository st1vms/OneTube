# Picalu-Datenschutzerklärung

**Gültig ab:** 18. Dezember 2026  
**Zuletzt aktualisiert:** 18. Dezember 2026  
**Herausgeber und Verantwortlicher:** Stefano Raneri (ansässig in Italien)  
**Kontakt:** stefano.maria.salvatore@gmail.com  

## 1. Zusammenfassung

Diese Datenschutzerklärung erläutert, wie Picalu – sowohl die Browser-Erweiterung Picalu als auch die Picalu-Website unter https://picalu.app (die „Website“) – mit Informationen umgeht.

Picalu ist eine Browser-Erweiterung für Chromium-basierte Browser (Manifest V3), die YouTube-Inhalte gemäß von Ihnen festgelegten Regeln filtert, hervorhebt, dedupliziert und überwacht. Sie verarbeitet keine YouTube-Seite, bis Sie ihren Erststart-Hinweis durch Auswahl von „Zustimmen und fortfahren“ akzeptieren. Der Stichwortabgleich und die KI-Analyse laufen auf Ihrem Gerät. Wir betreiben keine Server für die Erweiterung, und weder die Erweiterung noch die Website enthalten Analyse-, Telemetrie- oder Werbecode. Wir erhalten niemals Ihre Regeln, Ihren Aktivitätsverlauf oder die von Picalu analysierten YouTube-Inhalte und verkaufen oder teilen diese Informationen nicht.

Um zu funktionieren, verbindet sich die Erweiterung mit zwei externen Diensten: YouTube, um Informationen zu den von Ihnen gesehenen Videos abzurufen, und Hugging Face, jedoch nur, wenn Sie ein Smarte-KI-Modellpaket herunterladen möchten. Abschnitt 6 erklärt, was jeder Dienst erhält. Die Website ist eine statische Seite, die auf GitHub Pages ohne Cookies oder Tracking gehostet wird; Abschnitt 10 erklärt, was beim Besuch geschieht.

## 2. Wer für diese Datenschutzerklärung verantwortlich ist

Picalu und die Website werden von Stefano Raneri („wir“, „uns“ oder „unser“), ansässig in Italien, veröffentlicht. Fragen zu dieser Datenschutzerklärung oder zu unseren Datenpraktiken können an stefano.maria.salvatore@gmail.com gesendet werden.

Da die Picalu-Erweiterung Ihre Informationen auf Ihrem eigenen Gerät verarbeitet, erheben oder speichern wir diese Informationen nicht. Im Sinne der Datenschutz-Grundverordnung der EU („DSGVO“) handeln wir als Verantwortlicher ausschließlich für personenbezogene Daten, die Sie uns direkt zusenden (Abschnitt 9), sowie für die Bereitstellung der Website über unseren Hosting-Anbieter (Abschnitt 10).

## 3. Informationen, die Picalu auf Ihrem Gerät verarbeitet

**3.1 Ihre Regeln und Einstellungen.** Themenbezeichnungen, Stichwörter, Kanalnamen, Trefferschwellen, die von jeder Regel genutzten YouTube-Bereiche und -Quellen, Hervorhebungsfarben, Schalter für integrierte Regeln (wie „Gesponserte Videos/Shorts ausblenden“ und „NSFW-Inhalte ausblenden“), Einstellungen für Smarte KI und Hardware, Netzwerkeinstellungen (Modus „Geringer Datenverkehr“ und Modus „Nur Seitendaten“), Oberflächeneinstellungen (einschließlich Hell-/Dunkel-Design und Sprache der Benutzeroberfläche) sowie ein Nachweis darüber, dass und wann Sie den Erststart-Hinweis akzeptiert haben.

**3.2 YouTube-Seiteninhalte und Videoinformationen.** Wenn Sie www.youtube.com besuchen, liest Picalu die von Ihnen geöffneten YouTube-Seiten einschließlich der Daten, die diese Seiten von YouTube erhalten, um die angezeigten Videos und Shorts zu identifizieren. Für diese Videos verarbeitet es Video-IDs, Titel, Kanalnamen und -links, Beschreibungen, Tags, Kategorien, strukturierte Informationen (wie Spiel, Show, Standort und Kapitel), Untertitel und Transkripte, Kennzeichnungen für Altersbeschränkungen und gesponserte Inhalte sowie Vorschaubilder.

**3.3 Videobilder.** Wenn eine Regel so eingestellt ist, dass passende Videos während der Wiedergabe pausiert und weichgezeichnet werden, und die visuelle Erkennung aktiv ist, entnimmt Picalu herunterskalierte Bilder aus dem auf YouTube-Wiedergabeseiten laufenden Video mit niedriger Rate (standardmäßig 0,5 Bilder pro Sekunde, anpassbar im Erweiterten Modus). Die Bilder werden im Arbeitsspeicher analysiert und niemals gespeichert.

**3.4 Inhalte, die Sie zum Testen bereitstellen.** In der Live-Regel-Sandbox (Erweiterter Modus) können Sie einen YouTube-Link einfügen, einen Titel oder Untertitelausschnitt eingeben oder eine Bilddatei von Ihrem Computer auswählen, um Ihre Regeln zu testen. Picalu ruft die öffentlichen Informationen des verlinkten Videos von YouTube ab und analysiert alles auf Ihrem Gerät. Von Ihnen ausgewählte Bilder werden nirgendwo hochgeladen.

**3.5 Informationen, die Picalu ableitet.** Picalu erzeugt numerische Darstellungen („Embeddings“) von Videotexten, Vorschaubildern, Untertiteln, Kanälen und Ihren Regeln sowie Trefferwerte und -ergebnisse, um zu entscheiden, was ausgeblendet, hervorgehoben oder pausiert wird.

**3.6 Aktivitätsverlauf und Diagnoseprotokolle.** Jedes Mal, wenn Picalu ein Video ausblendet, hervorhebt oder pausiert, speichert es einen lokalen Eintrag im Aktivitätsverlauf mit Video-ID, Titel, Kanalnamen, der beteiligten Regel, dem getroffenen Ausschnitt und dem Wert, damit Sie nachvollziehen können, warum es gehandelt hat. Picalu führt außerdem technische Diagnoseprotokolle, die Sie im Erweiterten Modus einsehen können. Die Diagnoseprotokollierung ist standardmäßig aktiviert und kann unter Dashboard > Aktivitäten & Diagnose deaktiviert werden. Picalu ist so konzipiert, dass Cookies, Authentifizierungs-Header, API-Schlüssel, signierte Untertitel-URLs, Suchanfragen und andere URL-Parameter, Rohbilder oder -Frames, Embedding-Vektoren sowie vollständige Beschreibungen oder Transkripte in keines der beiden Protokolle geschrieben werden.

## 4. Wie Picalu diese Informationen verwendet

Picalu verwendet die oben beschriebenen Informationen ausschließlich, um die in der Erweiterung sichtbaren Funktionen bereitzustellen: Abgleich von Videos mit Ihren Regeln; Ausblenden, Maskieren, Hervorheben, Deduplizieren oder Pausieren; Anzeigen, warum ein Video getroffen wurde; Darstellung von Seitenstatistiken sowie Unterstützung bei der Fehlerbehebung. Die Informationen werden nicht für Werbung, Profiling oder irgendeinen Zweck verwendet, der nicht mit diesen Funktionen zusammenhängt.

## 5. Wo Informationen gespeichert werden und wie lange

Alles, was Picalu behält, wird in Ihrem Browserprofil auf Ihrem Gerät gespeichert:

- chrome.storage.local: Ihre Regeln, Einstellungen, kumulierten Zählerstände sowie—nur für Ausblenden-Regeln, bei denen Sie „Aufgedeckte Videos merken“ ausdrücklich aktivieren—die manuell aufgedeckten YouTube-Video-IDs dieser Regel (pro Regel begrenzt und beim Deaktivieren oder Löschen der Regel sofort gelöscht).
- IndexedDB: zwischengespeicherte Embeddings für Videos, die Ihnen begegnet sind (gespeichert mit jeder Video-ID bis zu dem von Ihnen festgelegten Limit, standardmäßig 5.000 Videos), Regeln, Kanäle sowie integrierte KI-Startanker-Vektoren (lokal für schnelle Neuladevorgänge gespeichert); Aktivitätsverlauf (bis zu dem von Ihnen festgelegten Limit, standardmäßig 1.000 Einträge); Diagnoseprotokolle (standardmäßig bis zu 4.000 Einträge); sowie temporäre Fortschrittsdaten während des Downloads eines Modellpakets.
- Cache Storage: heruntergeladene KI-Modelldateien.
- localStorage: kleinere Oberflächenzustände wie Ihre Einstellung für das Hell-/Dunkel-Design (`ytai_ui_theme`), die Sprache der Benutzeroberfläche (`ytai_ui_lang`) und ob der Anleitungsbereich eingeklappt ist.

Von YouTube abgerufene Informationen werden zudem kurzzeitig im Arbeitsspeicher gehalten, während Picalu läuft. Videobilder und ausgewählte Bilder werden ausschließlich im Arbeitsspeicher verarbeitet. Gespeicherte Informationen bleiben erhalten, bis sie gemäß diesen Limits ersetzt werden, Sie sie löschen oder Picalu deinstallieren; Ihr Browser entfernt den Speicher der Erweiterung, wenn Sie sie deinstallieren. Da der Embedding-Cache und der Aktivitätsverlauf Videos aufführen, die auf Ihren YouTube-Seiten erschienen sind, spiegeln sie einen Teil Ihres YouTube-Surfverhaltens wider.

## 6. Netzwerkverbindungen

**6.1 YouTube.** Um die Videos auszuwerten, die auf Ihren YouTube-Seiten erscheinen, sowie Videos, die Sie in der Live-Regel-Sandbox testen, sendet Picalu eigene Anfragen an youtube.com und i.ytimg.com – sowohl aus dem Hintergrundprozess der Erweiterung als auch innerhalb der YouTube-Seite –, um öffentliche Videoinformationen, Untertitel oder Transkripte und Vorschaubilder abzurufen. Diese Anfragen identifizieren die betreffenden Videos. Standardmäßig werden sie ohne Ihre YouTube-Cookies gesendet. Picalu wiederholt eine Anfrage mit den YouTube-Cookies Ihres Browsers nur dann, wenn YouTube eine cookielose Anfrage für die Untertitel oder das Transkript des Videos ablehnt, das Sie gerade ansehen, oder für eine von Ihnen gestartete Live-Regel-Sandbox-Abfrage; YouTube kann diese Wiederholungen auf dieselbe Weise mit Ihrem YouTube- oder Google-Konto verknüpfen wie Anfragen der YouTube-Seite selbst. Anfragen nach Vorschaubildern werden stets ohne Cookies gesendet. Picalu taktet seine Anfragen und drosselt sie, wenn YouTube eine Ratenbegrenzung signalisiert. Damit YouTube die vom Hintergrundprozess gesendeten Anfragen akzeptiert, wendet Picalu eine Browser-Netzwerkregel an, die die Adresse von YouTube als Origin und Referer setzt. Diese Regel gilt ausschließlich für die vier YouTube-Adressen, die Picalu für Videoinformationen, Untertitel und Transkripte verwendet; gilt nur für Anfragen, die die Erweiterung selbst auslöst; verändert keine Anfragen Ihrer YouTube-Tabs; und wird entfernt, während Picalu pausiert ist, bevor Sie den Erststart-Hinweis akzeptieren sowie im Modus „Nur Seitendaten“. Für den Umgang von YouTube mit diesen Anfragen gilt Googles Datenschutzerklärung.

**6.2 Modus „Geringer Datenverkehr“ und Modus „Nur Seitendaten“.** Der Modus „Geringer Datenverkehr“, der standardmäßig aktiv ist, wendet strengere Taktung und Seitenlimits an, scannt 1 Titel-Vorschaubild pro Video statt vier Frames und überspringt sekundäre Informationsabrufe bei Feed-Karten. Der Modus „Nur Seitendaten“, der standardmäßig aus ist, stoppt die Hintergrundanfragen an youtube.com für Videoinformationen und Untertitel und entfernt die in Abschnitt 6.1 beschriebene Netzwerkregel, sodass Picalu auf bereits in der YouTube-Seite geladene Informationen zurückgreift. Im Modus „Nur Seitendaten“ kann Picalu weiterhin Vorschaubilder von i.ytimg.com abrufen, Untertitel für das Video, das Sie gerade ansehen, innerhalb der YouTube-Seite anfordern und von Ihnen gestartete Live-Regel-Sandbox-Abfragen durchführen. Sie können beide Modi unter Dashboard > Smarte KI ändern.

**6.3 Hugging Face (Chrome Web Store-Version, nur auf Ihren Wunsch).** Wenn Sie auf Herunterladen für ein Smarte-KI-Modellpaket (EmbeddingGemma-300M und/oder SigLIP 2 Base) klicken, lädt Picalu öffentliche Modelldateien direkt von Hugging Face (huggingface.co sowie Subdomains von huggingface.co und hf.co) herunter. Wie bei jeder Website erhält Hugging Face Ihre IP-Adresse und Standard-Browser-Anfrageinformationen. Es erhält weder Ihre Regeln noch Ihre YouTube-Informationen oder Ihre Aktivitäten. Für diese Informationen gilt die eigene Datenschutzerklärung von Hugging Face. Nach dem Download läuft Smarte KI auf Ihrem Gerät. Versionen von Picalu, die mit bereits enthaltenen Modellen gebaut wurden („gebündelte“ Builds), stellen keine Verbindung zu Hugging Face her.

**6.4 Keine weiteren Verbindungen.** Picalu verbindet sich mit keinem von uns betriebenen Server und verwendet keine Analyse-, Telemetrie-, Absturzberichts- oder Werbedienste. Alle seine Netzwerkanfragen verwenden HTTPS.

## 7. Weitergabe von Informationen

Wir verkaufen, vermieten oder teilen Ihre Informationen nicht, und Picalu übermittelt sie an niemanden außer im Rahmen der in Abschnitt 6 beschriebenen Anfragen an YouTube und Hugging Face. Informationen verlassen Ihr Gerät nur, wenn Sie sie exportieren und sich entscheiden, sie zu teilen.

## 8. Von Ihnen erstellte Exporte

Sie können Ihre Regeln als JSON-Datei exportieren (Dashboard > Meine Themen) und im Erweiterten Modus einen Diagnosebericht exportieren oder kopieren (Dashboard > Aktivitäten & Diagnose). Eine Datei wird nur erstellt, wenn Sie auf „Exportieren“ oder „Kopieren“ klicken, und es wird nichts automatisch irgendwohin gesendet.

Ein Diagnosebericht enthält technische Informationen, darunter die Version und den Build von Picalu, Browser- und Betriebssystemdetails, Prozessor-, Arbeitsspeicher- und Grafikfähigkeiten, den Status der KI-Modelle und des Caches, Einstellungen, Zeiten, Bewertungswerte und Fehlermeldungen. Standardmäßig werden Video-IDs, Titel, Kanalnamen und -Handles, Trefferausschnitte sowie Ihre Regelnamen und Stichwörter durch Einweg-Pseudonyme ersetzt, die für diesen Export generiert werden (wie vid_*, chan_*, rule_* und kw_*). Wenn Sie „Sensible Daten einschließen“ ankreuzen, enthält der Bericht diese Details ungeschwärzt; diese Option ist standardmäßig deaktiviert und setzt sich beim Verlassen der Seite zurück. Bitte prüfen Sie jeden Bericht vor der Weitergabe und veröffentlichen Sie ungeschwärzte Berichte nicht an öffentlichen Orten wie öffentlichen GitHub-Issues.

## 9. Informationen, die Sie uns direkt senden

Wenn Sie uns per E-Mail kontaktieren, ein Problem auf GitHub melden oder sich über unsere Discord-Community an uns wenden, erhalten wir die Informationen, die Sie zu senden wählen, etwa Ihre E-Mail-Adresse, Ihren GitHub- oder Discord-Benutzernamen, Ihre Nachricht und jeden angehängten Diagnosebericht oder jede Datei. Die Bereitstellung dieser Informationen ist freiwillig, allerdings sind Ihre Kontaktdaten und der Nachrichteninhalt erforderlich, damit wir antworten oder Ihr Anliegen untersuchen können.

Wir verwenden diese Informationen ausschließlich, um Ihnen zu antworten, das gemeldete Problem zu untersuchen und zu beheben und die Zuverlässigkeit von Picalu zu verbessern. Unsere Rechtsgrundlage gemäß DSGVO ist unser berechtigtes Interesse an der Unterstützung von Picalu und der Beantwortung Ihrer Anfrage bzw. die Durchführung vorvertraglicher Maßnahmen auf Ihre Anfrage oder die Erfüllung eines Vertrags (Artikel 6 Absatz 1 Buchstabe f und Artikel 6 Absatz 1 Buchstabe b DSGVO). Wir lesen einen Diagnosebericht nur, wenn Sie ihn uns zu diesem Zweck zusenden, und verwenden von Ihnen gesendete personenbezogene Daten nicht für automatisierte Entscheidungen oder Profiling im Sinne von Artikel 22 DSGVO.

Support-E-Mails an stefano.maria.salvatore@gmail.com werden über den Gmail-Dienst von Google LLC verarbeitet, der als unser E-Mail-Hosting-Anbieter fungiert. Wir bewahren direkte E-Mail-Korrespondenz nur so lange auf, wie es für die Bearbeitung Ihrer Anfrage und etwaiger Rückfragen erforderlich ist – wobei erledigte Support-E-Mails in der Regel innerhalb von 12 Monaten gelöscht werden –, sofern keine längere Frist zur Geltendmachung, Ausübung oder Verteidigung von Rechtsansprüchen erforderlich ist.

Inhalte, die Sie in öffentlichen GitHub-Issues oder in Community-Kanälen auf Discord posten, sind für andere Nutzer sichtbar und unterliegen zudem der Allgemeinen Datenschutzerklärung von GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) bzw. der Datenschutzerklärung von Discord (https://discord.com/privacy). Bitte veröffentlichen Sie keine ungeschwärzten Diagnoseberichte oder privaten Informationen in öffentlichen GitHub-Issues oder Community-Kanälen auf Discord.

## 10. Die Picalu-Website (picalu.app)

**10.1 Hosting und Server-Protokolle.** Die Website unter https://picalu.app ist eine statische Seite, die direkt auf GitHub Pages gehostet wird, einem Hosting-Dienst von GitHub, Inc. (Vereinigte Staaten), ohne ein separates von uns betriebenes CDN oder einen Proxy. Wenn Sie die Website besuchen, verbindet sich Ihr Browser direkt mit GitHub Pages, das Ihre IP-Adresse und Standard-HTTP-Anfragemetadaten (wie den angeforderten Pfad, Datum und Uhrzeit, Referrer-URL und Browser-User-Agent) empfängt und vorübergehend protokollieren kann, um die Seiten auszuliefern, Missbrauch zu verhindern und die Sicherheit sowie Zuverlässigkeit des Hosting-Dienstes aufrechtzuerhalten. Wir erhalten diese Server-Protokolle nicht und haben keinen Zugriff darauf. Die Bereitstellung der Website über GitHub Pages stützt sich auf unser berechtigtes Interesse, Projektdokumentation und Download-Links sicher und zuverlässig bereitzustellen (Artikel 6 Absatz 1 Buchstabe f DSGVO). Die Verarbeitung von Hosting-Protokollen durch GitHub ist in der Allgemeinen Datenschutzerklärung von GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) näher beschrieben.

**10.2 Keine Cookies, Tracker oder Assets von Drittanbietern.** Die Website setzt keine Cookies und verwendet keine Analysen, Telemetrie, Werbeskripte, Zählpixel, externen Einbettungen oder entfernten Schriftart-/Asset-CDNs. Der interaktive Simulator auf der Website läuft vollständig in Ihrem Browser mit integrierten Beispieldaten und sendet keine Informationen irgendwohin.

**10.3 Lokale Design- und Spracheinstellungen.** Wenn Sie auf der Website zwischen Dunkel- und Hell-Modus umschalten oder eine Anzeigesprache auswählen, werden Ihre Entscheidungen im `localStorage` Ihres Browsers unter den Schlüsseln `picalu_site_theme` und `picalu_site_lang` gespeichert, damit sich die Website bei weiteren Besuchen an Ihre bevorzugte Darstellung und Sprache erinnert (eine einmalige Ausblendung des Sprachvorschlags wird nur im `sessionStorage` Ihres aktuellen Tabs gespeichert). Dieser Speicher dient ausschließlich der Funktion, verlässt niemals Ihr Gerät, wird nicht für Tracking verwendet und kann jederzeit in den Website-Dateneinstellungen Ihres Browsers gelöscht werden.

**10.4 Externe Links.** Die Website verlinkt auf externe Dienste wie GitHub, Discord, den Chrome Web Store und Googles Gemma-Nutzungsbedingungen. Sobald Sie einem externen Link folgen, gilt für Ihren Besuch die Datenschutzerklärung des jeweiligen Drittanbieters.

## 11. Internationale Datenübermittlungen

GitHub, Inc. (Betreiber von GitHub Pages und GitHub Issues), Google LLC (Betreiber von Gmail) und Discord Inc. (falls Sie uns über Discord kontaktieren) haben ihren Sitz in den Vereinigten Staaten. Dementsprechend können personenbezogene Daten, wenn Sie die Website besuchen oder uns wie in den Abschnitten 9 und 10 beschrieben Anfragen über diese Kanäle senden, in Länder außerhalb des Europäischen Wirtschaftsraums („EWR“) und des Vereinigten Königreichs übermittelt und dort verarbeitet werden.

Diese Dienstleister stützen sich auf anerkannte Übermittlungsgarantien nach Kapitel V der DSGVO, einschließlich der Zertifizierung nach dem EU-US-Datenschutzrahmen (und gegebenenfalls dessen britischer Erweiterung) und/oder der Standardvertragsklauseln der Europäischen Kommission. Weitere Einzelheiten finden sich in den Datenschutzhinweisen des jeweiligen Anbieters:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (optionale Smarte-KI-Modelldownloads in der Erweiterung): https://huggingface.co/privacy

## 12. Chrome Web Store User Data Policy

Die Verwendung von Informationen, die über Google-APIs empfangen werden, entspricht der Chrome Web Store User Data Policy einschließlich der Anforderungen an die eingeschränkte Nutzung (Limited Use). Insbesondere gilt:

- Picalu verwendet Daten ausschließlich zur Bereitstellung und Verbesserung seines einzigen Zwecks: dem Filtern und Hervorheben von YouTube-Inhalten nach Ihren festgelegten Regeln.
- Daten werden nicht an Dritte weitergegeben, mit Ausnahme der für diesen Zweck erforderlichen Anfragen an YouTube und Hugging Face (Abschnitt 6).
- Daten werden niemals verkauft; niemals für personalisierte Werbung verwendet oder weitergegeben; niemals an Werbeplattformen, Datenhändler oder andere Informationsweiterverkäufer übermittelt; und niemals zur Bestimmung der Kreditwürdigkeit oder für Kreditvergabezwecke genutzt.
- Wir lesen Ihre Daten nicht, außer einen Diagnosebericht oder andere Informationen, die Sie uns ausdrücklich zur Unterstützung zusenden (Abschnitt 9).

## 13. Ihre Wahlmöglichkeiten

- Schalten Sie Picalu jederzeit über seinen Hauptschalter aus.
- Nutzen Sie den Modus „Geringer Datenverkehr“ (standardmäßig aktiv) oder den Modus „Nur Seitendaten“, um Picalus Hintergrundanfragen an YouTube zu reduzieren oder zu stoppen (Dashboard > Smarte KI).
- Wählen Sie für jede Regel die genutzten YouTube-Bereiche und -Quellen (Titel und Kanal, Kategorie, Beschreibungen und Tags, Vorschaubilder und Videobilder, Untertitel und Transkripte) sowie, ob Videos während der Wiedergabe pausiert werden.
- Schalten Sie das Smarte-KI-Verständnis aus und verwenden Sie nur den Stichwortabgleich, oder laden Sie kein Modellpaket herunter.
- Schalten Sie die Diagnoseprotokollierung aus und löschen Sie Aktivitätsverlauf sowie Diagnoseprotokolle (Dashboard > Aktivitäten & Diagnose).
- Leeren Sie zwischengespeicherte Embeddings oder löschen Sie heruntergeladene Modelldateien (Dashboard > Smarte KI, Erweiterter Modus).
- Löschen Sie einzelne Regeln oder alle Regeln (Dashboard > Meine Themen).
- Löschen Sie die lokalen Design- und Spracheinstellungen der Website (`picalu_site_theme` und `picalu_site_lang`) jederzeit über die Website-Dateneinstellungen Ihres Browsers.
- Deinstallieren Sie Picalu, um alles zu entfernen, was es gespeichert hat.

## 14. Ihre Rechte

Auf Ihrem Gerät von der Erweiterung gespeicherte Informationen unterliegen Ihrer Kontrolle und können über die Optionen in Abschnitt 13 eingesehen, exportiert oder gelöscht werden; wir können nicht darauf zugreifen oder sie für Sie löschen, da wir sie nicht besitzen. Für personenbezogene Daten, die im Zusammenhang mit den Abschnitten 9 und 10 verarbeitet werden, haben Sie je nach Wohnort (einschließlich in der EU, im EWR und im Vereinigten Königreich) gegebenenfalls das Recht auf Auskunft, Berichtigung, Löschung oder Einschränkung unserer Verarbeitung, das Recht, aus Gründen, die sich aus Ihrer besonderen Situation ergeben, Widerspruch gegen eine auf berechtigten Interessen beruhende Verarbeitung einzulegen (Artikel 21 DSGVO), sowie das Recht, von Ihnen bereitgestellte Daten in einem übertragbaren Format zu erhalten. Da wir keine GitHub-Pages-Serverprotokolle erhalten oder einsehen können (Abschnitt 10.1), sind Anfragen zu diesen Hosting-Protokollen gemäß der Allgemeinen Datenschutzerklärung von GitHub direkt an GitHub zu richten.

Um Ihre Rechte hinsichtlich der von uns gespeicherten Daten auszuüben, kontaktieren Sie uns unter der oben genannten E-Mail-Adresse. Zudem haben Sie das Recht, Beschwerde bei einer Datenschutzaufsichtsbehörde einzureichen, beispielsweise beim italienischen Garante per la protezione dei dati personali (https://www.garanteprivacy.it) oder bei der Behörde an Ihrem gewöhnlichen Aufenthaltsort, Arbeitsort oder dem Ort des mutmaßlichen Verstoßes.

## 15. Sicherheit

Die von Picalu gespeicherten Informationen werden durch Ihr Browserprofil und Ihr Gerät geschützt. Jeder mit Zugriff auf Ihr Browserprofil kann möglicherweise Ihre Regeln und Ihren Aktivitätsverlauf einsehen; schützen Sie Ihr Gerät und Ihr Profil daher entsprechend. Die Website wird über HTTPS bereitgestellt, und alle von der Erweiterung gestellten Netzwerkanfragen verwenden HTTPS.

## 16. Kinder

Picalu ist ein Werkzeug für die Allgemeinheit und richtet sich nicht an Kinder. Wir nehmen nicht wissentlich personenbezogene Daten von Kindern entgegen; wenn Sie glauben, dass ein Kind uns personenbezogene Daten gesendet hat, kontaktieren Sie uns und wir werden diese löschen. Die Nutzung von YouTube selbst unterliegt weiterhin den Altersanforderungen von YouTube.

## 17. Änderungen an dieser Datenschutzerklärung

Wenn wir ändern, wie Picalu oder die Website mit Informationen umgeht – etwa durch das Hinzufügen optionaler kostenpflichtiger Funktionen, von Werbung oder einer neuen Netzwerkverbindung –, werden wir diese Datenschutzerklärung und ihr Datum „Zuletzt aktualisiert“ aktualisieren, die Änderung vor ihrem Wirksamwerden gut sichtbar in Picalu beschreiben und Ihre Einwilligung einholen, soweit Gesetz oder Chrome Web Store-Richtlinie dies verlangen. Die aktuelle Fassung ist im Picalu-Repository (github.com/st1vms/Picalu), auf der Website (https://picalu.app/privacy.html) und über den Link im Chrome Web Store-Eintrag veröffentlicht.

## 18. Keine Zugehörigkeit

Picalu ist eine unabhängige Erweiterung und steht in keiner Verbindung zu Google LLC oder YouTube und wird von diesen weder unterstützt noch gesponsert. YouTube ist eine Marke von Google LLC.
