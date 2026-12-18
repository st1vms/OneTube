# Política de privacidad de Picalu

**Fecha de entrada en vigor:** 18 de diciembre de 2026  
**Última actualización:** 18 de diciembre de 2026  
**Editor y responsable del tratamiento:** Stefano Raneri (establecido en Italia)  
**Contacto:** stefano.maria.salvatore@gmail.com  

## 1. Resumen

Esta Política explica cómo Picalu —tanto la extensión de navegador Picalu como el sitio web de Picalu en https://picalu.app (el «Sitio web»)— trata la información.

Picalu es una extensión de navegador para navegadores basados en Chromium (Manifest V3) que filtra, destaca, elimina duplicados y supervisa el contenido de YouTube según las reglas que tú configures. No procesa ninguna página de YouTube hasta que aceptes su aviso inicial seleccionando «Aceptar y continuar». Su coincidencia de palabras clave y su análisis de IA se ejecutan en tu dispositivo. No operamos servidores para la extensión y ni la extensión ni el Sitio web contienen código de analíticas, telemetría ni publicidad. Nunca recibimos tus reglas, tu historial de actividad ni el contenido de YouTube que Picalu analiza, y no vendemos ni compartimos esa información.

Para funcionar, la extensión se conecta a dos servicios externos: YouTube, para obtener información sobre los vídeos que ves, y Hugging Face, únicamente si decides descargar un paquete de modelos de IA inteligente. La Sección 6 explica qué recibe cada uno de ellos. El Sitio web es un sitio estático alojado en GitHub Pages sin cookies ni rastreo; la Sección 10 explica qué ocurre cuando lo visitas.

## 2. Responsable de esta Política

Picalu y el Sitio web son publicados por Stefano Raneri («nosotros», «nos» o «nuestro»), establecido en Italia. Las preguntas sobre esta Política o sobre nuestras prácticas de datos pueden enviarse a stefano.maria.salvatore@gmail.com.

Dado que la extensión Picalu procesa tu información en tu propio dispositivo, no recopilamos ni conservamos esa información. En virtud del Reglamento General de Protección de Datos de la UE («RGPD»), actuamos como responsable del tratamiento únicamente respecto a los datos personales que nos envías directamente (Sección 9) y para poner el Sitio web a disposición a través de nuestro proveedor de alojamiento (Sección 10).

## 3. Información que Picalu procesa en tu dispositivo

**3.1 Tus reglas y ajustes.** Etiquetas de temas, palabras clave, nombres de canales, umbrales de coincidencia, las superficies y fuentes de YouTube que usa cada regla, colores de resaltado, interruptores de reglas integradas (como «Ocultar vídeos/Shorts patrocinados» y «Ocultar contenido NSFW»), preferencias de IA inteligente y de hardware, ajustes de red (modos de bajo tráfico y solo datos de página), preferencias de interfaz (incluido el tema claro/oscuro y la preferencia de idioma de la interfaz) y un registro de que aceptaste el aviso inicial y cuándo.

**3.2 Contenido de páginas de YouTube e información de vídeos.** Cuando navegas por www.youtube.com, Picalu lee las páginas de YouTube que abres, incluidos los datos que esas páginas reciben de YouTube, para identificar los vídeos y Shorts mostrados. Para esos vídeos procesa identificadores de vídeo, títulos, nombres y enlaces de canales, descripciones, etiquetas, categorías, información estructurada (como juego, programa, ubicación y capítulos), subtítulos y transcripciones, etiquetas de restricción de edad y contenido patrocinado, y miniaturas.

**3.3 Fotogramas de vídeo.** Cuando una regla está configurada para pausar y difuminar vídeos coincidentes durante la reproducción y la coincidencia visual está activa, Picalu muestrea fotogramas reducidos del vídeo que se reproduce en páginas de reproducción de YouTube a una frecuencia baja (0,5 fotogramas por segundo por defecto, ajustable en Modo avanzado). Los fotogramas se analizan en memoria y nunca se guardan.

**3.4 Contenido que proporcionas para pruebas.** En el Laboratorio de reglas (Modo avanzado), puedes pegar un enlace de YouTube, introducir un título o fragmento de subtítulo, o seleccionar un archivo de imagen de tu equipo para probar tus reglas. Picalu obtiene de YouTube la información pública del vídeo enlazado y lo analiza todo en tu dispositivo. Las imágenes que seleccionas no se suben a ningún sitio.

**3.5 Información que Picalu deriva.** Picalu crea representaciones numéricas («embeddings») del texto del vídeo, miniaturas, subtítulos, canales y tus reglas, junto con puntuaciones de coincidencia y resultados, para decidir qué ocultar, destacar o pausar.

**3.6 Historial de actividad y registros de diagnóstico.** Cada vez que Picalu oculta, destaca o pausa un vídeo, guarda una entrada local en el historial de actividad con el identificador del vídeo, título, nombre del canal, la regla implicada, el fragmento coincidente y la puntuación, para que puedas ver por qué actuó. Picalu también conserva registros técnicos de diagnóstico, que puedes consultar en Modo avanzado. El registro de diagnóstico está activado por defecto y puede desactivarse en Panel > Actividad y diagnóstico. Picalu está diseñado para que las cookies, cabeceras de autenticación, claves API, URL firmadas de subtítulos, consultas de búsqueda y otros parámetros de URL, imágenes o fotogramas sin procesar, vectores de embeddings y descripciones o transcripciones completas no se escriban en ninguno de los dos registros.

## 4. Cómo utiliza Picalu esta información

Picalu utiliza la información descrita anteriormente únicamente para ofrecer las funciones que ves en la extensión: comparar vídeos con tus reglas; ocultarlos, cubrirlos, destacarlos, eliminar duplicados o pausarlos; mostrar por qué coincidió un vídeo; mostrar estadísticas de la página; y ayudarte a diagnosticar problemas. No se utiliza para publicidad, elaboración de perfiles ni ningún fin ajeno a estas funciones.

## 5. Dónde se almacena la información y durante cuánto tiempo

Todo lo que Picalu conserva se almacena en tu perfil del navegador en tu dispositivo:

- chrome.storage.local: tus reglas, ajustes, recuentos acumulados y—solo en las reglas de Ocultar donde actives expresamente «Recordar vídeos revelados»—los ID de vídeo de YouTube que reveles manualmente para esa regla (con límite por regla y borrados al desactivar la opción o eliminar la regla).
- IndexedDB: embeddings en caché de los vídeos que encontraste (guardados con cada ID de vídeo hasta el límite que configures, 5.000 vídeos por defecto), reglas, canales y vectores de anclaje iniciales integrados de IA (guardados localmente para recargas rápidas); historial de actividad (hasta el límite que configures, 1.000 entradas por defecto); registros de diagnóstico (hasta 4.000 entradas por defecto); y datos temporales de progreso mientras se descarga un paquete de modelos.
- Cache Storage: archivos de modelos de IA descargados.
- localStorage: estado menor de la interfaz, como tu preferencia de tema claro/oscuro (`ytai_ui_theme`), tu preferencia de idioma de interfaz (`ytai_ui_lang`) y si el panel de Guía está contraído.

La información obtenida de YouTube también se mantiene brevemente en memoria mientras Picalu se ejecuta. Los fotogramas y las imágenes se procesan únicamente en memoria. La información almacenada permanece hasta que se sustituya según estos límites, la elimines o desinstales Picalu; tu navegador elimina el almacenamiento de la extensión cuando la desinstalas. Dado que la caché de embeddings y el historial de actividad enumeran vídeos que aparecieron en tus páginas de YouTube, reflejan parte de tu navegación en YouTube.

## 6. Conexiones de red

**6.1 YouTube.** Para evaluar los vídeos que aparecen en tus páginas de YouTube, y los vídeos que pruebas en el Laboratorio de reglas, Picalu envía sus propias solicitudes a youtube.com e i.ytimg.com, desde el proceso en segundo plano de la extensión y desde dentro de la página de YouTube, para obtener información pública del vídeo, subtítulos o transcripciones y miniaturas. Estas solicitudes identifican los vídeos en cuestión. Por defecto se envían sin tus cookies de YouTube. Picalu reintenta con las cookies de YouTube de tu navegador solo cuando YouTube rechaza una solicitud sin cookies para los subtítulos o la transcripción del vídeo que estás viendo, o para una consulta del Laboratorio de reglas que tú inicies; YouTube puede asociar esos reintentos con tu cuenta de YouTube o Google del mismo modo que las solicitudes realizadas por la propia página de YouTube. Las solicitudes de miniaturas se envían siempre sin cookies. Picalu regula el ritmo de sus solicitudes y retrocede cuando YouTube señala un límite de frecuencia. Para que YouTube acepte las solicitudes enviadas desde el proceso en segundo plano, Picalu aplica una regla de red del navegador que establece la dirección de YouTube como origen y referencia (`Origin` y `Referer`). La regla cubre únicamente las cuatro direcciones de YouTube que Picalu usa para información de vídeos, subtítulos y transcripciones; se aplica solo a solicitudes iniciadas por la propia extensión; no modifica ninguna solicitud realizada por tus pestañas de YouTube; y se elimina mientras Picalu está en pausa, antes de que aceptes el aviso inicial y en el modo solo datos de página. La Política de privacidad de Google rige cómo YouTube trata estas solicitudes.

**6.2 Modos de bajo tráfico y solo datos de página.** El modo de bajo tráfico, activado por defecto, aplica un ritmo más estricto y límites por página, analiza una miniatura de portada por vídeo en lugar de cuatro fotogramas y omite consultas secundarias de información para las tarjetas del feed. El modo solo datos de página, desactivado por defecto, detiene las solicitudes en segundo plano a youtube.com para información de vídeos y subtítulos y elimina la regla de red descrita en la Sección 6.1, de modo que Picalu se apoya en la información ya cargada en la página de YouTube. En el modo solo datos de página, Picalu aún puede obtener miniaturas de i.ytimg.com, solicitar subtítulos del vídeo que estás viendo desde dentro de la página de YouTube y realizar consultas del Laboratorio de reglas que tú inicies. Puedes cambiar ambos modos en Panel > IA inteligente.

**6.3 Hugging Face (versión de Chrome Web Store, solo si lo eliges).** Si haces clic para descargar un paquete de modelos de IA inteligente (EmbeddingGemma-300M y/o SigLIP 2 Base), Picalu descarga archivos públicos de modelos directamente desde Hugging Face (huggingface.co y subdominios de huggingface.co y hf.co). Como en cualquier sitio web, Hugging Face recibe tu dirección IP y la información estándar de solicitud del navegador. No recibe tus reglas, tu información de YouTube ni tu actividad. La propia política de privacidad de Hugging Face rige esa información. Tras la descarga, la IA inteligente se ejecuta en tu dispositivo. Las versiones de Picalu compiladas con los modelos incluidos (compilaciones «integradas» o *bundled*) no se conectan a Hugging Face.

**6.4 Ninguna otra conexión.** Picalu no se conecta a ningún servidor operado por nosotros y no utiliza servicios de analíticas, telemetría, informes de fallos ni publicidad. Todas sus solicitudes de red usan HTTPS.

## 7. Compartición de información

No vendemos, alquilamos ni compartimos tu información, y Picalu no la transfiere a nadie aparte de las solicitudes a YouTube y Hugging Face descritas en la Sección 6. La información sale de tu dispositivo únicamente si la exportas y decides compartirla.

## 8. Exportaciones que creas

Puedes exportar tus reglas como un archivo JSON (Panel > Mis temas) y, en Modo avanzado, exportar o copiar un informe de diagnóstico (Panel > Actividad y diagnóstico). Solo se crea un archivo cuando haces clic en Exportar o Copiar, y nunca se envía nada automáticamente a ningún sitio.

Un informe de diagnóstico contiene información técnica, incluida la versión y compilación de Picalu, detalles del navegador y sistema operativo, capacidades de procesador, memoria y gráficos, estado de modelos de IA y caché, ajustes, tiempos, puntuaciones y mensajes de error. Por defecto, los ID de vídeo, títulos, nombres e identificadores de canal, fragmentos coincidentes y los nombres y palabras clave de tus reglas se sustituyen por seudónimos unidireccionales generados para esa exportación (como `vid_*`, `chan_*`, `rule_*` y `kw_*`). Si marcas «Incluir datos sensibles», el informe incluye esos detalles sin anonimizar; esta opción está desactivada por defecto y se restablece al salir de la página. Revisa cualquier informe antes de compartirlo y no publiques informes sin anonimizar en lugares públicos como issues públicos de GitHub.

## 9. Información que nos envías directamente

Si contactas con nosotros por correo electrónico, informas de una incidencia en GitHub o nos escribes a través de nuestra comunidad de Discord, recibimos la información que decidas enviarnos, como tu dirección de correo electrónico, nombre de usuario de GitHub o Discord, tu mensaje y cualquier informe de diagnóstico o archivo que adjuntes. Facilitar esta información es voluntario, aunque tus datos de contacto y el contenido del mensaje son necesarios para poder responderte o investigar tu solicitud.

Utilizamos esta información únicamente para responderte, investigar y corregir el problema del que informes y mejorar la fiabilidad de Picalu. Nuestra base jurídica conforme al RGPD es nuestro interés legítimo en dar soporte a Picalu y responder a tu consulta, o adoptar medidas a petición tuya antes de celebrar o ejecutar un contrato (artículo 6.1.f y artículo 6.1.b del RGPD). Solo leemos un informe de diagnóstico cuando nos lo envías con este fin, y no utilizamos los datos personales que nos envíes para decisiones automatizadas ni elaboración de perfiles en el sentido del artículo 22 del RGPD.

Los correos de soporte enviados a stefano.maria.salvatore@gmail.com se procesan a través del servicio Gmail de Google LLC, que actúa como nuestro proveedor de alojamiento de correo electrónico. Conservamos la correspondencia directa por correo electrónico solo durante el tiempo necesario para atender tu solicitud y cualquier seguimiento —eliminando habitualmente los correos de soporte resueltos en un plazo de 12 meses— salvo que se requiera un periodo más largo para formular, ejercer o defender reclamaciones legales.

El contenido que publiques en issues públicos de GitHub o en canales comunitarios de Discord es visible para otros usuarios y también se rige por la Declaración de Privacidad General de GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) o la Política de Privacidad de Discord (https://discord.com/privacy), según corresponda. No publiques informes de diagnóstico sin anonimizar ni información privada en issues públicos de GitHub ni en canales comunitarios de Discord.

## 10. El sitio web de Picalu (picalu.app)

**10.1 Alojamiento y registros del servidor.** El Sitio web en https://picalu.app es un sitio estático alojado directamente en GitHub Pages, un servicio de alojamiento operado por GitHub, Inc. (Estados Unidos), sin ningún CDN o proxy separado operado por nosotros. Cuando visitas el Sitio web, tu navegador se conecta directamente a GitHub Pages, que recibe y puede registrar temporalmente tu dirección IP y metadatos estándar de solicitud HTTP (como la ruta solicitada, fecha y hora, URL de referencia y agente de usuario del navegador) para entregar las páginas, prevenir abusos y mantener la seguridad y fiabilidad del servicio de alojamiento. No recibimos ni tenemos acceso a esos registros del servidor. La puesta a disposición del Sitio web mediante GitHub Pages se basa en nuestro interés legítimo en ofrecer documentación del proyecto y enlaces de descarga de forma segura y fiable (artículo 6.1.f del RGPD). El tratamiento de los registros de alojamiento por parte de GitHub se describe con más detalle en la Declaración de Privacidad General de GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Sin cookies, rastreadores ni recursos de terceros.** El Sitio web no establece cookies y no utiliza analíticas, telemetría, scripts publicitarios, píxeles de seguimiento, incrustaciones externas ni CDN de fuentes o recursos remotos. El simulador interactivo del Sitio web se ejecuta íntegramente en tu navegador utilizando datos de ejemplo integrados y no envía ninguna información a ningún sitio.

**10.3 Preferencias locales de tema e idioma.** Si cambias entre el modo oscuro y el modo claro o seleccionas un idioma de visualización en el Sitio web, tus elecciones se guardan en el `localStorage` de tu navegador bajo las claves `picalu_site_theme` y `picalu_site_lang` para que el sitio recuerde tu apariencia e idioma preferidos entre visitas (el descarte puntual de una sugerencia de idioma se guarda solo en `sessionStorage` para tu pestaña actual). Este almacenamiento es estrictamente funcional, nunca sale de tu dispositivo, no se utiliza para rastreo y puede borrarse en cualquier momento en la configuración de datos del sitio de tu navegador.

**10.4 Enlaces externos.** El Sitio web enlaza a servicios externos como GitHub, Discord, Chrome Web Store y los términos de Gemma de Google. Una vez que sigues un enlace externo, la política de privacidad de ese servicio tercero rige tu visita.

## 11. Transferencias internacionales de datos

GitHub, Inc. (que opera GitHub Pages y GitHub Issues), Google LLC (que opera Gmail) y Discord Inc. (si contactas con nosotros vía Discord) tienen su sede en Estados Unidos. En consecuencia, cuando visitas el Sitio web o nos envías consultas por esos canales según lo descrito en las Secciones 9 y 10, los datos personales pueden transferirse y tratarse en países fuera del Espacio Económico Europeo («EEE») y el Reino Unido.

Dichos proveedores de servicios se basan en garantías de transferencia reconocidas en virtud del Capítulo V del RGPD, incluida la certificación conforme al Marco de Privacidad de Datos UE-EE. UU. (y su extensión del Reino Unido, cuando corresponda) y/o las Cláusulas Contractuales Tipo de la Comisión Europea. Puedes consultar más detalles en la documentación de privacidad de cada proveedor:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (descargas opcionales de modelos de IA inteligente en la extensión): https://huggingface.co/privacy

## 12. Política de datos de usuario de Chrome Web Store

El uso de la información recibida de las API de Google cumplirá con la Política de datos de usuario de Chrome Web Store, incluidos los requisitos de Uso limitado. En particular:

- Picalu utiliza los datos únicamente para proporcionar y mejorar su finalidad única: filtrar y destacar contenido de YouTube según las reglas que tú configures.
- Los datos no se transfieren a terceros, salvo las solicitudes a YouTube y Hugging Face necesarias para esa finalidad (Sección 6).
- Los datos nunca se venden; nunca se utilizan ni transfieren para publicidad personalizada; nunca se transfieren a plataformas publicitarias, corredores de datos u otros revendedores de información; y nunca se utilizan para determinar la solvencia crediticia ni para fines de préstamo.
- No leemos tus datos, salvo un informe de diagnóstico u otra información que decidas enviarnos para recibir soporte (Sección 9).

## 13. Tus opciones

- Desactiva Picalu en cualquier momento con su interruptor principal.
- Usa el modo de bajo tráfico (activado por defecto) o el modo solo datos de página para reducir o detener las consultas en segundo plano de Picalu a YouTube (Panel > IA inteligente).
- Para cada regla, elige las superficies y fuentes de YouTube que utiliza (título y canal, categoría, descripciones y etiquetas, miniaturas y fotogramas, subtítulos y transcripciones) y si pausa vídeos durante la reproducción.
- Desactiva la comprensión por IA inteligente y usa solo coincidencia de palabras clave, o no descargues nunca un paquete de modelos.
- Desactiva el registro de diagnóstico y borra el historial de actividad y los registros de diagnóstico (Panel > Actividad y diagnóstico).
- Vacía los embeddings en caché o elimina los archivos de modelos descargados (Panel > IA inteligente, Modo avanzado).
- Elimina reglas individuales o todas las reglas (Panel > Mis temas).
- Borra las preferencias locales de tema e idioma del Sitio web (`picalu_site_theme` y `picalu_site_lang`) en cualquier momento desde la configuración de datos del sitio de tu navegador.
- Desinstala Picalu para eliminar todo lo que haya almacenado.

## 14. Tus derechos

La información almacenada por la extensión en tu dispositivo está bajo tu control y puede consultarse, exportarse o eliminarse con las opciones de la Sección 13; no podemos acceder a ella ni eliminarla por ti porque no la tenemos. Para los datos personales tratados en relación con las Secciones 9 y 10, puedes tener derecho, según el lugar donde vivas (incluida la UE, el EEE y el Reino Unido), a acceder a ellos, rectificarlos, suprimirlos o limitar nuestro uso, a oponerte por motivos relacionados con tu situación particular al tratamiento basado en intereses legítimos (artículo 21 del RGPD) y a recibir los datos que nos hayas facilitado en un formato portable. Dado que no recibimos ni tenemos acceso a los registros del servidor de GitHub Pages (Sección 10.1), las solicitudes relativas a esos registros de alojamiento deben dirigirse a GitHub conforme a su Declaración de Privacidad General.

Para ejercer tus derechos respecto a los datos que conservamos, contacta con nosotros en la dirección de correo electrónico indicada arriba. También tienes derecho a presentar una reclamación ante una autoridad de control de protección de datos, como el Garante per la protezione dei dati personali de Italia (https://www.garanteprivacy.it) o la autoridad del lugar donde residas habitualmente, trabajes o donde se haya producido una supuesta infracción.

## 15. Seguridad

La información almacenada por Picalu está protegida por tu perfil del navegador y tu dispositivo. Cualquier persona con acceso a tu perfil del navegador podría ver tus reglas y tu historial de actividad, por lo que debes proteger tu dispositivo y perfil en consecuencia. El Sitio web se sirve mediante HTTPS y todas las solicitudes de red realizadas por la extensión utilizan HTTPS.

## 16. Menores

Picalu es una herramienta para público general y no está dirigida a menores. No recibimos conscientemente información personal de menores; si crees que un menor nos ha enviado información personal, ponte en contacto con nosotros y la eliminaremos. El uso de YouTube en sí sigue sujeto a los requisitos de edad de YouTube.

## 17. Cambios en esta Política

Si cambiamos la forma en que Picalu o el Sitio web tratan la información —por ejemplo, añadiendo funciones de pago opcionales, publicidad o cualquier nueva conexión de red— actualizaremos esta Política y su fecha de «Última actualización» y describiremos el cambio de forma destacada en Picalu antes de que entre en vigor, solicitando tu consentimiento cuando la ley o la política de Chrome Web Store así lo exijan. La versión vigente está publicada en el repositorio de Picalu (github.com/st1vms/Picalu), en el Sitio web (https://picalu.app/privacy.html) y enlazada desde la ficha de Chrome Web Store.

## 18. No afiliación

Picalu es una extensión independiente y no está afiliada, respaldada ni patrocinada por Google LLC ni por YouTube. YouTube es una marca comercial de Google LLC.
