# Politique de confidentialité de Picalu

**Date d'entrée en vigueur :** 18 décembre 2026  
**Dernière mise à jour :** 18 décembre 2026  
**Éditeur et responsable du traitement :** Stefano Raneri (établi en Italie)  
**Contact :** stefano.maria.salvatore@gmail.com  

## 1. Résumé

La présente Politique explique comment Picalu — tant l'extension de navigateur Picalu que le site web Picalu à l'adresse https://picalu.app (le « Site ») — traite les informations.

Picalu est une extension de navigateur pour les navigateurs basés sur Chromium (Manifest V3) qui filtre, met en avant, dédoublonne et surveille le contenu YouTube selon les règles que vous définissez. Elle ne traite aucune page YouTube tant que vous n'avez pas accepté son avis initial en sélectionnant « Accepter et continuer ». Sa correspondance par mots-clés et son analyse par IA s'exécutent sur votre appareil. Nous n'exploitons aucun serveur pour l'extension, et ni l'extension ni le Site ne contiennent de code d'analyse, de télémétrie ou de publicité. Nous ne recevons jamais vos règles, votre historique d'activité ou le contenu YouTube que Picalu analyse, et nous ne vendons ni ne partageons ces informations.

Pour fonctionner, l'extension se connecte à deux services externes : YouTube, pour récupérer des informations sur les vidéos que vous voyez, et Hugging Face, uniquement si vous choisissez de télécharger un pack de modèles d'IA intelligente. La Section 6 explique ce que chacun reçoit. Le Site est un site statique hébergé sur GitHub Pages sans cookies ni suivi ; la Section 10 explique ce qui se passe lorsque vous le visitez.

## 2. Responsable de la présente Politique

Picalu et le Site sont publiés par Stefano Raneri (« nous », « notre » ou « nos »), établi en Italie. Les questions concernant cette Politique ou nos pratiques relatives aux données peuvent être adressées à stefano.maria.salvatore@gmail.com.

Parce que l'extension Picalu traite vos informations sur votre propre appareil, nous ne collectons ni ne détenons ces informations. Au titre du Règlement général sur la protection des données de l'UE (« RGPD »), nous agissons en tant que responsable du traitement uniquement pour les données à caractère personnel que vous nous envoyez directement (Section 9) et pour la mise à disposition du Site via notre hébergeur (Section 10).

## 3. Informations traitées par Picalu sur votre appareil

**3.1 Vos règles et paramètres.** Libellés de sujets, mots-clés, noms de chaînes, seuils de correspondance, surfaces et sources YouTube utilisées par chaque règle, couleurs de mise en avant, interrupteurs de règles intégrées (telles que « Masquer les vidéos/Shorts sponsorisés » et « Masquer le contenu NSFW »), préférences d'IA intelligente et de matériel, paramètres réseau (modes Trafic réduit et Données de page uniquement), préférences d'interface (y compris le thème Clair/Sombre et la préférence de langue de l'interface) ainsi qu'un enregistrement indiquant que vous avez accepté l'avis initial et à quel moment.

**3.2 Contenu des pages YouTube et informations sur les vidéos.** Lorsque vous naviguez sur www.youtube.com, Picalu lit les pages YouTube que vous ouvrez, y compris les données que ces pages reçoivent de YouTube, pour identifier les vidéos et Shorts affichés. Pour ces vidéos, elle traite les identifiants vidéo, titres, noms et liens de chaînes, descriptions, tags, catégories, informations structurées (telles que jeu, émission, lieu et chapitres), sous-titres et transcriptions, mentions de limite d'âge et de contenu sponsorisé, et miniatures.

**3.3 Images vidéo.** Lorsqu'une règle est configurée pour mettre en pause et flouter les vidéos correspondantes pendant la lecture et que la correspondance visuelle est active, Picalu échantillonne des images réduites de la vidéo en cours de lecture sur les pages de lecture YouTube à une cadence faible (0,5 image par seconde par défaut, réglable en Mode avancé). Les images sont analysées en mémoire et ne sont jamais enregistrées.

**3.4 Contenu que vous fournissez pour les tests.** Dans le Bac à sable de règles (Mode avancé), vous pouvez coller un lien YouTube, saisir un titre ou extrait de sous-titre, ou sélectionner un fichier image depuis votre ordinateur pour tester vos règles. Picalu récupère les informations publiques de la vidéo liée auprès de YouTube et analyse le tout sur votre appareil. Les images que vous sélectionnez ne sont envoyées nulle part.

**3.5 Informations dérivées par Picalu.** Picalu crée des représentations numériques (« embeddings ») du texte vidéo, des miniatures, des sous-titres, des chaînes et de vos règles, ainsi que des scores et résultats de correspondance, pour décider quoi masquer, mettre en avant ou mettre en pause.

**3.6 Historique d'activité et journaux de diagnostic.** Chaque fois que Picalu masque, met en avant ou met en pause une vidéo, elle enregistre une entrée locale dans l'historique d'Activité avec l'identifiant vidéo, le titre, le nom de la chaîne, la règle concernée, l'extrait correspondant et le score, afin que vous puissiez voir pourquoi elle a agi. Picalu conserve également des journaux techniques de diagnostic, consultables en Mode avancé. La journalisation de diagnostic est activée par défaut et peut être désactivée dans Tableau de bord > Activité et diagnostics. Picalu est conçue pour que les cookies, en-têtes d'authentification, clés API, URL signées de sous-titres, requêtes de recherche et autres paramètres d'URL, images ou trames brutes, vecteurs d'embeddings et descriptions ou transcriptions complètes ne soient écrits dans aucun des deux journaux.

## 4. Comment Picalu utilise ces informations

Picalu utilise les informations décrites ci-dessus uniquement pour fournir les fonctionnalités visibles dans l'extension : comparer les vidéos à vos règles ; les masquer, recouvrir, mettre en avant, dédoublonner ou mettre en pause ; afficher pourquoi une vidéo a correspondu ; afficher les statistiques de la page ; et vous aider à diagnostiquer des problèmes. Elles ne sont pas utilisées pour la publicité, le profilage ni aucune finalité étrangère à ces fonctionnalités.

## 5. Où les informations sont stockées et pendant combien de temps

Tout ce que Picalu conserve est stocké dans votre profil de navigateur sur votre appareil :

- chrome.storage.local : vos règles, paramètres, compteurs cumulés et—uniquement pour les règles Masquer où vous activez expressément « Mémoriser les vidéos révélées »—les identifiants de vidéos YouTube révélées manuellement pour cette règle (plafonnés par règle et effacés dès la désactivation ou la suppression de la règle).
- IndexedDB : embeddings en cache des vidéos rencontrées (stockés avec chaque identifiant vidéo jusqu'à la limite que vous fixez, 5 000 vidéos par défaut), règles, chaînes et vecteurs d'ancrage initiaux d'IA intégrés (conservés localement pour des rechargements rapides) ; historique d'Activité (jusqu'à la limite que vous fixez, 1 000 entrées par défaut) ; journaux de diagnostic (jusqu'à 4 000 entrées par défaut) ; et données temporaires de progression pendant le téléchargement d'un pack de modèles.
- Cache Storage : fichiers de modèles d'IA téléchargés.
- localStorage : état mineur d'interface, tel que votre préférence de thème Clair/Sombre (`ytai_ui_theme`), votre préférence de langue d'interface (`ytai_ui_lang`) et l'état réduit ou non du panneau de guide.

Les informations récupérées depuis YouTube sont également conservées brièvement en mémoire pendant l'exécution de Picalu. Les images et trames sont traitées en mémoire uniquement. Les informations stockées demeurent jusqu'à leur remplacement selon ces limites, leur suppression par vos soins ou la désinstallation de Picalu ; votre navigateur supprime le stockage de l'extension lorsque vous la désinstallez. Parce que le cache d'embeddings et l'historique d'Activité listent des vidéos apparues sur vos pages YouTube, ils reflètent une partie de votre navigation sur YouTube.

## 6. Connexions réseau

**6.1 YouTube.** Pour évaluer les vidéos qui apparaissent sur vos pages YouTube et les vidéos que vous testez dans le Bac à sable de règles, Picalu envoie ses propres requêtes à youtube.com et i.ytimg.com, depuis le processus d'arrière-plan de l'extension et depuis la page YouTube, afin de récupérer les informations publiques vidéo, les sous-titres ou transcriptions et les miniatures. Ces requêtes identifient les vidéos concernées. Par défaut, elles sont envoyées sans vos cookies YouTube. Picalu réessaie avec les cookies YouTube de votre navigateur uniquement lorsque YouTube rejette une requête sans cookie pour les sous-titres ou la transcription de la vidéo que vous regardez, ou pour une recherche dans le Bac à sable de règles que vous lancez ; YouTube peut associer ces nouvelles tentatives à votre compte YouTube ou Google de la même manière que les requêtes émises par la page YouTube elle-même. Les requêtes de miniatures sont toujours envoyées sans cookies. Picalu régule la cadence de ses requêtes et ralentit lorsque YouTube signale une limite de débit. Pour que YouTube accepte les requêtes envoyées depuis le processus d'arrière-plan, Picalu applique une règle réseau du navigateur qui définit l'adresse de YouTube comme origine et référent. La règle couvre uniquement les quatre adresses YouTube que Picalu utilise pour les informations vidéo, les sous-titres et les transcriptions ; s'applique uniquement aux requêtes lancées par l'extension elle-même ; ne modifie aucune requête émise par vos onglets YouTube ; et est retirée lorsque Picalu est en pause, avant votre acceptation de l'avis initial et en mode Données de page uniquement. La Politique de confidentialité de Google régit la façon dont YouTube traite ces requêtes.

**6.2 Modes Trafic réduit et Données de page uniquement.** Le mode Trafic réduit, activé par défaut, applique une cadence plus stricte et des limites par page, analyse une miniature de couverture par vidéo au lieu de quatre images et ignore les recherches secondaires d'informations pour les cartes du flux. Le mode Données de page uniquement, désactivé par défaut, arrête les requêtes d'arrière-plan vers youtube.com pour les informations vidéo et les sous-titres et supprime la règle réseau décrite à la Section 6.1, de sorte que Picalu s'appuie sur les informations déjà chargées dans la page YouTube. En mode Données de page uniquement, Picalu peut encore récupérer des miniatures depuis i.ytimg.com, demander les sous-titres de la vidéo que vous regardez depuis la page YouTube et effectuer les recherches du Bac à sable de règles que vous lancez. Vous pouvez modifier ces deux modes dans Tableau de bord > IA intelligente.

**6.3 Hugging Face (version Chrome Web Store, uniquement si vous le choisissez).** Si vous cliquez pour télécharger un pack de modèles d'IA intelligente (EmbeddingGemma-300M et/ou SigLIP 2 Base), Picalu télécharge des fichiers publics de modèles directement depuis Hugging Face (huggingface.co et les sous-domaines de huggingface.co et hf.co). Comme pour tout site web, Hugging Face reçoit votre adresse IP et les informations standard de requête du navigateur. Il ne reçoit ni vos règles, ni vos informations YouTube, ni votre activité. La propre politique de confidentialité de Hugging Face régit ces informations. Après le téléchargement, l'IA intelligente s'exécute sur votre appareil. Les versions de Picalu compilées avec les modèles inclus (versions « intégrées » ou *bundled*) ne se connectent pas à Hugging Face.

**6.4 Aucune autre connexion.** Picalu ne se connecte à aucun serveur exploité par nous et n'utilise aucun service d'analyse, de télémétrie, de rapport de plantage ou de publicité. Toutes ses requêtes réseau utilisent HTTPS.

## 7. Partage des informations

Nous ne vendons, ne louons ni ne partageons vos informations, et Picalu ne les transfère à personne en dehors des requêtes vers YouTube et Hugging Face décrites à la Section 6. Les informations ne quittent votre appareil que si vous les exportez et choisissez de les partager.

## 8. Exportations que vous créez

Vous pouvez exporter vos règles sous forme de fichier JSON (Tableau de bord > Mes sujets) et, en Mode avancé, exporter ou copier un rapport de diagnostic (Tableau de bord > Activité et diagnostics). Un fichier n'est créé que lorsque vous cliquez sur Exporter ou Copier, et rien n'est envoyé automatiquement nulle part.

Un rapport de diagnostic contient des informations techniques, notamment la version et le type de compilation de Picalu, les détails du navigateur et du système d'exploitation, les capacités du processeur, de la mémoire et des graphismes, l'état des modèles d'IA et du cache, les paramètres, les temps d'exécution, les scores et les messages d'erreur. Par défaut, les identifiants vidéo, titres, noms et pseudos de chaînes, extraits correspondants ainsi que les noms et mots-clés de vos règles sont remplacés par des pseudonymes unidirectionnels générés pour cet export (tels que `vid_*`, `chan_*`, `rule_*` et `kw_*`). Si vous cochez « Inclure les données sensibles », le rapport inclut ces éléments sans anonymisation ; cette option est désactivée par défaut et se réinitialise lorsque vous quittez la page. Veuillez vérifier tout rapport avant de le partager et ne publiez pas de rapports non anonymisés dans des lieux publics tels que des tickets GitHub publics.

## 9. Informations que vous nous envoyez directement

Si vous nous contactez par e-mail, signalez un problème sur GitHub ou nous joignez via notre communauté Discord, nous recevons les informations que vous choisissez d'envoyer, telles que votre adresse e-mail, votre nom d'utilisateur GitHub ou Discord, votre message et tout rapport de diagnostic ou fichier joint. La fourniture de ces informations est volontaire, bien que vos coordonnées et le contenu du message soient nécessaires pour que nous puissions vous répondre ou examiner votre demande.

Nous utilisons ces informations uniquement pour vous répondre, examiner et corriger le problème signalé et améliorer la fiabilité de Picalu. Notre base juridique au titre du RGPD est notre intérêt légitime à assurer le support de Picalu et à répondre à votre demande, ou l'exécution de mesures prises à votre demande préalablement à la conclusion ou à l'exécution d'un contrat (article 6, paragraphe 1, point f) et article 6, paragraphe 1, point b) du RGPD). Nous ne consultons un rapport de diagnostic que lorsque vous nous l'envoyez à cette fin, et nous n'utilisons pas les données personnelles que vous nous envoyez pour une prise de décision automatisée ou un profilage au sens de l'article 22 du RGPD.

Les e-mails de support envoyés à stefano.maria.salvatore@gmail.com sont traités via le service Gmail de Google LLC, qui agit en tant que notre fournisseur d'hébergement de messagerie. Nous ne conservons la correspondance directe par e-mail que pendant la durée nécessaire au traitement de votre demande et de son suivi éventuel — en supprimant habituellement les e-mails de support résolus dans un délai de 12 mois — sauf si une durée plus longue est requise pour constater, exercer ou défendre des droits en justice.

Le contenu que vous publiez dans des tickets GitHub publics ou sur des canaux communautaires Discord est visible par d'autres utilisateurs et est également régi par la Déclaration de confidentialité générale de GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) ou la Politique de confidentialité de Discord (https://discord.com/privacy), selon le cas. Veuillez ne pas publier de rapports de diagnostic non anonymisés ni d'informations privées dans des tickets GitHub publics ou sur des canaux communautaires Discord.

## 10. Le site web Picalu (picalu.app)

**10.1 Hébergement et journaux du serveur.** Le Site à l'adresse https://picalu.app est un site statique hébergé directement sur GitHub Pages, un service d'hébergement exploité par GitHub, Inc. (États-Unis), sans aucun CDN ni proxy distinct exploité par nos soins. Lorsque vous visitez le Site, votre navigateur se connecte directement à GitHub Pages, qui reçoit et peut journaliser temporairement votre adresse IP et les métadonnées standard de requête HTTP (telles que le chemin demandé, la date et l'heure, l'URL de référence et l'agent utilisateur du navigateur) afin de délivrer les pages, prévenir les abus et maintenir la sécurité et la fiabilité du service d'hébergement. Nous ne recevons pas ces journaux de serveur et n'y avons pas accès. La mise à disposition du Site via GitHub Pages repose sur notre intérêt légitime à fournir de façon sûre et fiable la documentation du projet et les liens de téléchargement (article 6, paragraphe 1, point f) du RGPD). Le traitement des journaux d'hébergement par GitHub est décrit plus en détail dans la Déclaration de confidentialité générale de GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Aucun cookie, traceur ni ressource tierce.** Le Site ne dépose aucun cookie et n'utilise aucune analyse, télémétrie, script publicitaire, pixel de suivi, contenu intégré externe ni CDN distant de polices ou de ressources. Le simulateur interactif sur le Site s'exécute entièrement dans votre navigateur à l'aide de données d'exemple intégrées et n'envoie aucune information nulle part.

**10.3 Préférences locales de thème et de langue.** Si vous basculez entre le mode Sombre et le mode Clair ou sélectionnez une langue d'affichage sur le Site, vos choix sont enregistrés dans le `localStorage` de votre navigateur sous les clés `picalu_site_theme` et `picalu_site_lang` afin que le site mémorise votre apparence et votre langue préférées d'une visite à l'autre (le rejet ponctuel d'une suggestion de langue est conservé uniquement dans `sessionStorage` pour votre onglet en cours). Ce stockage est strictement fonctionnel, ne quitte jamais votre appareil, n'est pas utilisé à des fins de suivi et peut être effacé à tout moment dans les paramètres de données de site de votre navigateur.

**10.4 Liens externes.** Le Site comporte des liens vers des services externes tels que GitHub, Discord, le Chrome Web Store et les conditions Gemma de Google. Une fois que vous suivez un lien externe, la politique de confidentialité de ce service tiers régit votre visite.

## 11. Transferts internationaux de données

GitHub, Inc. (qui exploite GitHub Pages et GitHub Issues), Google LLC (qui exploite Gmail) et Discord Inc. (si vous nous contactez via Discord) sont établis aux États-Unis. Par conséquent, lorsque vous visitez le Site ou nous adressez des demandes par ces canaux comme décrit aux Sections 9 et 10, des données personnelles peuvent être transférées vers des pays situés hors de l'Espace économique européen (« EEE ») et du Royaume-Uni et y être traitées.

Ces prestataires s'appuient sur des garanties de transfert reconnues au titre du Chapitre V du RGPD, notamment la certification dans le cadre du EU–US Data Privacy Framework (et son extension britannique, le cas échéant) et/ou les Clauses contractuelles types de la Commission européenne. De plus amples détails figurent dans la documentation de confidentialité de chaque prestataire :

- GitHub : https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube) : https://policies.google.com/privacy
- Discord : https://discord.com/privacy
- Hugging Face (téléchargements optionnels de modèles d'IA intelligente dans l'extension) : https://huggingface.co/privacy

## 12. Règlement relatif aux données utilisateur du Chrome Web Store

L'utilisation des informations reçues des API Google respectera le Règlement relatif aux données utilisateur du Chrome Web Store, y compris les exigences d'utilisation limitée (Limited Use). En particulier :

- Picalu utilise les données uniquement pour fournir et améliorer sa finalité unique : filtrer et mettre en avant le contenu YouTube selon les règles que vous définissez.
- Les données ne sont pas transférées à des tiers, à l'exception des requêtes vers YouTube et Hugging Face nécessaires à cette finalité (Section 6).
- Les données ne sont jamais vendues ; jamais utilisées ni transférées pour la publicité personnalisée ; jamais transférées à des plateformes publicitaires, courtiers en données ou autres revendeurs d'informations ; et jamais utilisées pour évaluer la solvabilité ou à des fins de prêt.
- Nous ne lisons pas vos données, à l'exception d'un rapport de diagnostic ou d'autres informations que vous choisissez de nous envoyer pour obtenir de l'aide (Section 9).

## 13. Vos choix

- Désactivez Picalu à tout moment à l'aide de son interrupteur principal.
- Utilisez le mode Trafic réduit (activé par défaut) ou le mode Données de page uniquement pour réduire ou arrêter les requêtes d'arrière-plan de Picalu vers YouTube (Tableau de bord > IA intelligente).
- Pour chaque règle, choisissez les surfaces et sources YouTube utilisées (titre et chaîne, catégorie, descriptions et tags, miniatures et images vidéo, sous-titres et transcriptions) et si elle met les vidéos en pause pendant la lecture.
- Désactivez la compréhension par IA intelligente pour n'utiliser que la correspondance par mots-clés, ou ne téléchargez jamais de pack de modèles.
- Désactivez la journalisation de diagnostic et effacez l'historique d'Activité ainsi que les journaux de diagnostic (Tableau de bord > Activité et diagnostics).
- Videz les embeddings en cache ou supprimez les fichiers de modèles téléchargés (Tableau de bord > IA intelligente, Mode avancé).
- Supprimez des règles individuelles ou toutes les règles (Tableau de bord > Mes sujets).
- Effacez les préférences locales de thème et de langue du Site (`picalu_site_theme` et `picalu_site_lang`) à tout moment dans les paramètres de données de site de votre navigateur.
- Désinstallez Picalu pour supprimer tout ce qu'elle a stocké.

## 14. Vos droits

Les informations stockées par l'extension sur votre appareil sont sous votre contrôle et peuvent être consultées, exportées ou supprimées à l'aide des options de la Section 13 ; nous ne pouvons pas y accéder ni les supprimer pour vous car nous ne les détenons pas. Concernant les données personnelles traitées dans le cadre des Sections 9 et 10, vous pouvez disposer du droit, selon votre lieu de résidence (y compris dans l'UE, l'EEE et au Royaume-Uni), d'accéder à ces données, de les rectifier, de les effacer ou d'en limiter notre utilisation, de vous opposer pour des motifs tenant à votre situation particulière au traitement fondé sur des intérêts légitimes (article 21 du RGPD) et de recevoir les données que vous avez fournies dans un format portable. Étant donné que nous ne recevons pas les journaux du serveur GitHub Pages et n'y avons pas accès (Section 10.1), les demandes concernant ces journaux d'hébergement doivent être adressées à GitHub conformément à sa Déclaration de confidentialité générale.

Pour exercer vos droits à l'égard des données que nous détenons, contactez-nous à l'adresse e-mail indiquée ci-dessus. Vous avez également le droit d'introduire une réclamation auprès d'une autorité de contrôle chargée de la protection des données, telle que le Garante per la protezione dei dati personali italien (https://www.garanteprivacy.it) ou l'autorité du lieu où vous résidez habituellement, travaillez ou où une violation présumée a été commise.

## 15. Sécurité

Les informations stockées par Picalu sont protégées par votre profil de navigateur et votre appareil. Toute personne ayant accès à votre profil de navigateur peut voir vos règles et votre historique d'Activité ; protégez donc votre appareil et votre profil en conséquence. Le Site est servi via HTTPS et toutes les requêtes réseau effectuées par l'extension utilisent HTTPS.

## 16. Mineurs

Picalu est un outil destiné au grand public et ne s'adresse pas aux enfants. Nous ne recevons pas sciemment de données personnelles d'enfants ; si vous pensez qu'un enfant nous a envoyé des données personnelles, contactez-nous et nous les supprimerons. L'utilisation de YouTube lui-même reste soumise aux conditions d'âge de YouTube.

## 17. Modifications de la présente Politique

Si nous modifions la façon dont Picalu ou le Site traitent les informations — par exemple en ajoutant des fonctionnalités payantes optionnelles, de la publicité ou toute nouvelle connexion réseau — nous mettrons à jour cette Politique et sa date de « Dernière mise à jour » et décrirons le changement de manière visible dans Picalu avant son entrée en vigueur, en demandant votre consentement lorsque la loi ou le règlement du Chrome Web Store l'exige. La version en vigueur est publiée dans le dépôt Picalu (github.com/st1vms/Picalu), sur le Site (https://picalu.app/privacy.html) et référencée sur la fiche du Chrome Web Store.

## 18. Absence d'affiliation

Picalu est une extension indépendante qui n'est ni affiliée à, ni approuvée, ni sponsorisée par Google LLC ou YouTube. YouTube est une marque de Google LLC.
