# Política de Privacidade do Picalu

**Data de entrada em vigor:** 18 de dezembro de 2026  
**Última atualização:** 18 de dezembro de 2026  
**Editor e responsável pelo tratamento:** Stefano Raneri (estabelecido em Itália)  
**Contacto:** stefano.maria.salvatore@gmail.com  

## 1. Resumo

Esta Política explica como o Picalu — tanto a extensão de navegador Picalu como o site do Picalu em https://picalu.app (o «Site») — trata a informação.

O Picalu é uma extensão de navegador para navegadores baseados em Chromium (Manifest V3) que filtra, destaca, remove duplicados e monitoriza conteúdo do YouTube de acordo com as regras que definir. Não processa qualquer página do YouTube até aceitar o seu aviso inicial selecionando «Aceitar e continuar». A correspondência de palavras-chave e a análise de IA executam-se no seu dispositivo. Não operamos servidores para a extensão e nem a extensão nem o Site contêm código de analítica, telemetria ou publicidade. Nunca recebemos as suas regras, o seu histórico de atividade ou o conteúdo do YouTube que o Picalu analisa, e não vendemos nem partilhamos essa informação.

Para funcionar, a extensão liga-se a dois serviços externos: ao YouTube, para obter informação sobre os vídeos que vê, e ao Hugging Face, apenas se optar por transferir um pacote de modelos da IA Inteligente. A Secção 6 explica o que cada um deles recebe. O Site é um sítio estático alojado no GitHub Pages sem cookies nem rastreio; a Secção 10 explica o que acontece quando o visita.

## 2. Quem É Responsável por Esta Política

O Picalu e o Site são publicados por Stefano Raneri («nós», «nos» ou «nosso»), estabelecido em Itália. Questões sobre esta Política ou sobre as nossas práticas de dados podem ser enviadas para stefano.maria.salvatore@gmail.com.

Uma vez que a extensão Picalu processa a sua informação no seu próprio dispositivo, não recolhemos nem detemos essa informação. Nos termos do Regulamento Geral sobre a Proteção de Dados da UE («RGPD»), atuamos como responsável pelo tratamento apenas para os dados pessoais que nos envia diretamente (Secção 9) e para disponibilizar o Site através do nosso fornecedor de alojamento (Secção 10).

## 3. Informação que o Picalu Processa no Seu Dispositivo

**3.1 As suas regras e definições.** Rótulos de tópicos, palavras-chave, nomes de canais, limiares de correspondência, as superfícies e fontes do YouTube utilizadas por cada regra, cores de destaque, interruptores de regras integradas (como «Ocultar Vídeos/Shorts Patrocinados» e «Ocultar Conteúdo NSFW»), preferências da IA Inteligente e de hardware, definições de rede (modos de Baixo Tráfego e Apenas Dados da Página), preferências de interface (incluindo tema Claro/Escuro e preferência de idioma da interface) e um registo de que aceitou o aviso inicial e quando.

**3.2 Conteúdo de páginas do YouTube e informação de vídeos.** Quando navega em www.youtube.com, o Picalu lê as páginas do YouTube que abre, incluindo os dados que essas páginas recebem do YouTube, para identificar os vídeos e Shorts apresentados. Para esses vídeos, processa IDs de vídeo, títulos, nomes e ligações de canais, descrições, etiquetas, categorias, informação estruturada (como jogo, programa, local e capítulos), legendas e transcrições, rótulos de restrição de idade e conteúdo patrocinado e miniaturas.

**3.3 Fotogramas de vídeo.** Quando uma regra está configurada para pausar e desfocar vídeos correspondentes durante a reprodução e a correspondência visual está ativa, o Picalu amostra fotogramas reduzidos do vídeo em reprodução nas páginas de reprodução do YouTube a uma taxa reduzida (0,5 fotogramas por segundo por predefinição, ajustável no Modo Avançado). Os fotogramas são analisados em memória e nunca são guardados.

**3.4 Conteúdo fornecido por si para testes.** No Ambiente de Testes de Regras (Modo Avançado), pode colar uma ligação do YouTube, introduzir um título ou excerto de legenda ou selecionar um ficheiro de imagem do seu computador para testar as suas regras. O Picalu obtém a informação pública do vídeo associado a partir do YouTube e analisa tudo no seu dispositivo. As imagens que seleciona não são carregadas para lado nenhum.

**3.5 Informação que o Picalu deriva.** O Picalu cria representações numéricas («embeddings») de texto de vídeo, miniaturas, legendas, canais e das suas regras, juntamente com pontuações e resultados de correspondência, para decidir o que ocultar, destacar ou pausar.

**3.6 Histórico de atividade e registos de diagnóstico.** Sempre que o Picalu oculta, destaca ou pausa um vídeo, guarda um registo local no histórico de Atividade com o ID do vídeo, título, nome do canal, a regra envolvida, o excerto correspondente e a pontuação, para que possa ver porque atuou. O Picalu mantém também registos técnicos de diagnóstico, que pode consultar no Modo Avançado. O registo de diagnóstico está ligado por predefinição e pode ser desligado em Painel > Atividade e Diagnóstico. O Picalu foi concebido para que cookies, cabeçalhos de autenticação, chaves de API, URLs assinados de legendas, consultas de pesquisa e outros parâmetros de URL, imagens ou fotogramas em bruto, vetores de embedding e descrições ou transcrições completas não sejam escritos em nenhum dos registos.

## 4. Como o Picalu Utiliza Esta Informação

O Picalu utiliza a informação descrita acima apenas para disponibilizar as funcionalidades que vê na extensão: comparar vídeos com as suas regras; ocultá-los, cobri-los, destacá-los, remover duplicados ou pausá-los; mostrar porque correspondeu um vídeo; apresentar estatísticas da página; e ajudá-lo a diagnosticar problemas. Não é utilizada para publicidade, definição de perfis ou qualquer finalidade alheia a essas funcionalidades.

## 5. Onde a Informação É Guardada e Durante Quanto Tempo

Tudo o que o Picalu conserva é guardado no perfil do seu navegador no seu dispositivo:

- chrome.storage.local: as suas regras, definições, contagens acumuladas e—apenas nas regras Ocultar em que ativar expressamente «Memorizar vídeos revelados»—os IDs de vídeos do YouTube revelados manualmente para essa regra (limitados por regra e apagados imediatamente ao desativar a opção ou eliminar a regra).
- IndexedDB: embeddings em cache dos vídeos que encontrou (guardados com cada ID de vídeo até ao limite que definir, 5.000 vídeos por predefinição), regras, canais e vetores âncora iniciais integrados de IA (mantidos localmente para recarregamentos rápidos); histórico de Atividade (até ao limite que definir, 1.000 entradas por predefinição); registos de diagnóstico (até 4.000 entradas por predefinição); e dados temporários de progresso enquanto um pacote de modelos é transferido.
- Cache Storage: ficheiros de modelos de IA transferidos.
- localStorage: estado menor da interface, como a sua preferência de tema Claro/Escuro (`ytai_ui_theme`), preferência de idioma da interface (`ytai_ui_lang`) e se o painel de Guia está recolhido.

A informação obtida do YouTube é também mantida brevemente em memória enquanto o Picalu está em execução. Os fotogramas e imagens são processados apenas em memória. A informação guardada permanece até ser substituída ao abrigo destes limites, eliminada por si ou até desinstalar o Picalu; o seu navegador remove o armazenamento da extensão quando a desinstala. Como a cache de embeddings e o histórico de Atividade listam vídeos que surgiram nas suas páginas do YouTube, refletem parte da sua navegação no YouTube.

## 6. Ligações de Rede

**6.1 YouTube.** Para avaliar os vídeos que surgem nas suas páginas do YouTube e vídeos que testa no Ambiente de Testes de Regras, o Picalu envia os seus próprios pedidos para youtube.com e i.ytimg.com, a partir do processo em segundo plano da extensão e a partir da página do YouTube, para obter informação pública de vídeo, legendas ou transcrições e miniaturas. Estes pedidos identificam os vídeos em questão. Por predefinição, são enviados sem os seus cookies do YouTube. O Picalu volta a tentar com os cookies do YouTube do seu navegador apenas quando o YouTube rejeita um pedido sem cookies para as legendas ou transcrição do vídeo que está a ver, ou para uma consulta no Ambiente de Testes de Regras iniciada por si; o YouTube pode associar essas novas tentativas à sua conta do YouTube ou da Google da mesma forma que os pedidos efetuados pela própria página do YouTube. Os pedidos de miniaturas são sempre enviados sem cookies. O Picalu regula o ritmo dos pedidos e abranda quando o YouTube sinaliza um limite de frequência. Para que o YouTube aceite os pedidos enviados a partir do processo em segundo plano, o Picalu aplica uma regra de rede do navegador que define o endereço do YouTube como origem e referência. A regra abrange apenas os quatro endereços do YouTube que o Picalu utiliza para informação de vídeo, legendas e transcrições; aplica-se somente a pedidos iniciados pela própria extensão; não altera nenhum pedido efetuado pelos seus separadores do YouTube; e é removida enquanto o Picalu está em pausa, antes de aceitar o aviso inicial e no modo Apenas Dados da Página. A Política de Privacidade da Google rege a forma como o YouTube trata estes pedidos.

**6.2 Modos de Baixo Tráfego e Apenas Dados da Página.** O modo de Baixo Tráfego, ligado por predefinição, aplica ritmo mais rigoroso e limites por página, analisa uma miniatura de capa por vídeo em vez de quatro fotogramas e ignora consultas secundárias de informação para cartões do feed. O modo Apenas Dados da Página, desligado por predefinição, interrompe os pedidos em segundo plano para youtube.com para informação de vídeo e legendas e remove a regra de rede descrita na Secção 6.1, pelo que o Picalu assenta na informação já carregada na página do YouTube. No modo Apenas Dados da Página, o Picalu pode ainda obter miniaturas a partir de i.ytimg.com, pedir legendas do vídeo que está a ver a partir da página do YouTube e efetuar consultas no Ambiente de Testes de Regras iniciadas por si. Pode alterar ambos os modos em Painel > IA Inteligente.

**6.3 Hugging Face (versão da Chrome Web Store, apenas se optar).** Se clicar para transferir um pacote de modelos da IA Inteligente (EmbeddingGemma-300M e/ou SigLIP 2 Base), o Picalu transfere ficheiros públicos do modelo diretamente do Hugging Face (huggingface.co e subdomínios de huggingface.co e hf.co). Como em qualquer site, o Hugging Face recebe o seu endereço IP e informação padrão de pedido do navegador. Não recebe as suas regras, a sua informação do YouTube nem a sua atividade. A própria política de privacidade do Hugging Face rege essa informação. Após a transferência, a IA Inteligente executa-se no seu dispositivo. As versões do Picalu compiladas com os modelos incluídos (compilações «integradas» ou *bundled*) não se ligam ao Hugging Face.

**6.4 Sem outras ligações.** O Picalu não se liga a nenhum servidor operado por nós e não utiliza serviços de analítica, telemetria, relatório de falhas ou publicidade. Todos os seus pedidos de rede utilizam HTTPS.

## 7. Partilha de Informação

Não vendemos, alugamos nem partilhamos a sua informação, e o Picalu não a transfere para ninguém além dos pedidos ao YouTube e ao Hugging Face descritos na Secção 6. A informação só sai do seu dispositivo se a exportar e optar por a partilhar.

## 8. Exportações que Cria

Pode exportar as suas regras como um ficheiro JSON (Painel > Os Meus Tópicos) e, no Modo Avançado, exportar ou copiar um relatório de diagnóstico (Painel > Atividade e Diagnóstico). Só é criado um ficheiro quando clica em Exportar ou Copiar, e nada é enviado automaticamente para lado nenhum.

Um relatório de diagnóstico contém informação técnica, incluindo a versão e compilação do Picalu, pormenores do navegador e sistema operativo, capacidades de processador, memória e gráficos, estado de modelos de IA e cache, definições, tempos, pontuações e mensagens de erro. Por predefinição, os IDs de vídeo, títulos, nomes e identificadores de canais, excertos correspondentes e os nomes e palavras-chave das suas regras são substituídos por pseudónimos unidirecionais gerados para essa exportação (como `vid_*`, `chan_*`, `rule_*` e `kw_*`). Se assinalar «Incluir dados sensíveis», o relatório inclui esses pormenores sem anonimização; esta opção está desligada por predefinição e é reposta ao sair da página. Reveja qualquer relatório antes de o partilhar e não publique relatórios não anonimizados em locais públicos, como issues públicos no GitHub.

## 9. Informação que Nos Envia Diretamente

Se nos contactar por e-mail, comunicar um problema no GitHub ou falar connosco através da nossa comunidade no Discord, recebemos a informação que escolher enviar, tal como o seu endereço de e-mail, nome de utilizador do GitHub ou Discord, a sua mensagem e qualquer relatório de diagnóstico ou ficheiro que anexar. O fornecimento desta informação é voluntário, embora os seus dados de contacto e o conteúdo da mensagem sejam necessários para lhe respondermos ou investigarmos o seu pedido.

Utilizamos esta informação apenas para lhe responder, investigar e corrigir o problema comunicado e melhorar a fiabilidade do Picalu. O nosso fundamento jurídico ao abrigo do RGPD é o nosso interesse legítimo em prestar apoio ao Picalu e responder à sua questão, ou efetuar diligências a seu pedido antes de celebrar ou executar um contrato (Artigo 6.º, n.º 1, alínea f) e Artigo 6.º, n.º 1, alínea b) do RGPD). Lemos um relatório de diagnóstico apenas quando no-lo envia para esse efeito, e não utilizamos dados pessoais que nos envie para decisões automatizadas nem definição de perfis na aceção do Artigo 22.º do RGPD.

Os e-mails de suporte enviados para stefano.maria.salvatore@gmail.com são processados através do serviço Gmail da Google LLC, que atua como nosso fornecedor de alojamento de correio eletrónico. Conservamos a correspondência direta por e-mail apenas pelo tempo necessário para tratar do seu pedido e de eventual acompanhamento — eliminando habitualmente os e-mails de suporte resolvidos no prazo de 12 meses — salvo quando for necessário um prazo mais longo para declarar, exercer ou defender um direito num processo judicial.

O conteúdo que publicar em issues públicos no GitHub ou em canais comunitários do Discord fica visível para outros utilizadores e rege-se também pela Declaração Geral de Privacidade do GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) ou pela Política de Privacidade do Discord (https://discord.com/privacy), consoante aplicável. Não publique relatórios de diagnóstico não anonimizados nem informação privada em issues públicos no GitHub nem em canais comunitários do Discord.

## 10. O Site do Picalu (picalu.app)

**10.1 Alojamento e registos do servidor.** O Site em https://picalu.app é um sítio estático alojado diretamente no GitHub Pages, um serviço de alojamento operado pela GitHub, Inc. (Estados Unidos), sem qualquer CDN ou proxy separado operado por nós. Quando visita o Site, o seu navegador liga-se diretamente ao GitHub Pages, que recebe e pode registar temporariamente o seu endereço IP e metadados padrão de pedido HTTP (como o caminho pedido, data e hora, URL de referência e user agent do navegador) para entregar as páginas, prevenir abusos e manter a segurança e fiabilidade do serviço de alojamento. Não recebemos nem temos acesso a esses registos de servidor. A disponibilização do Site através do GitHub Pages baseia-se no nosso interesse legítimo em fornecer documentação do projeto e ligações de transferência de forma segura e fiável (Artigo 6.º, n.º 1, alínea f) do RGPD). O tratamento dos registos de alojamento pelo GitHub encontra-se descrito em pormenor na Declaração Geral de Privacidade do GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Sem cookies, rastreadores ou recursos de terceiros.** O Site não define cookies e não utiliza analítica, telemetria, scripts de publicidade, píxeis de seguimento, incorporações externas nem CDNs remotas de tipos de letra ou recursos. O simulador interativo do Site executa-se integralmente no seu navegador usando dados de exemplo integrados e não envia qualquer informação para lado nenhum.

**10.3 Preferências locais de tema e idioma.** Se alternar entre o modo Escuro e Claro ou selecionar um idioma de apresentação no Site, as suas escolhas são guardadas no `localStorage` do seu navegador sob as chaves `picalu_site_theme` e `picalu_site_lang` para que o site recorde a sua aparência e idioma preferidos entre visitas (a dispensa pontual de uma sugestão de idioma é mantida apenas em `sessionStorage` para o separador atual). Este armazenamento é estritamente funcional, nunca sai do seu dispositivo, não é utilizado para rastreio e pode ser limpo a qualquer momento nas definições de dados do site do seu navegador.

**10.4 Ligações externas.** O Site apresenta ligações para serviços externos como GitHub, Discord, Chrome Web Store e os termos do Gemma da Google. Ao seguir uma ligação externa, a política de privacidade desse serviço terceiro rege a sua visita.

## 11. Transferências Internacionais de Dados

A GitHub, Inc. (que opera o GitHub Pages e o GitHub Issues), a Google LLC (que opera o Gmail) e a Discord Inc. (caso nos contacte via Discord) têm sede nos Estados Unidos. Por conseguinte, quando visita o Site ou nos envia pedidos de contacto através desses canais conforme descrito nas Secções 9 e 10, os dados pessoais podem ser transferidos e tratados em países fora do Espaço Económico Europeu («EEE») e do Reino Unido.

Esses prestadores de serviços recorrem a garantias de transferência reconhecidas nos termos do Capítulo V do RGPD, incluindo certificação ao abrigo do Quadro de Privacidade de Dados UE–EUA (e a respetiva extensão do Reino Unido, quando aplicável) e/ou as Cláusulas Contratuais-Tipo da Comissão Europeia. Mais pormenores estão disponíveis na documentação de privacidade de cada prestador:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (transferências opcionais de modelos da IA Inteligente na extensão): https://huggingface.co/privacy

## 12. Política de Dados de Utilizador da Chrome Web Store

A utilização da informação recebida das APIs da Google cumprirá a Política de Dados de Utilizador da Chrome Web Store, incluindo os requisitos de Utilização Limitada. Em particular:

- O Picalu utiliza os dados apenas para fornecer e melhorar a sua finalidade única: filtrar e destacar conteúdo do YouTube de acordo com as regras que definir.
- Os dados não são transferidos para terceiros, exceto os pedidos ao YouTube e ao Hugging Face necessários para essa finalidade (Secção 6).
- Os dados nunca são vendidos; nunca são utilizados nem transferidos para publicidade personalizada; nunca são transferidos para plataformas de publicidade, corretores de dados ou outros revendedores de informação; e nunca são utilizados para determinar a solvabilidade ou para fins de empréstimo.
- Não lemos os seus dados, exceto um relatório de diagnóstico ou outra informação que opte por nos enviar para suporte (Secção 9).

## 13. As Suas Escolhas

- Desligue o Picalu a qualquer momento com o seu interruptor principal.
- Utilize o modo de Baixo Tráfego (ligado por predefinição) ou o modo Apenas Dados da Página para reduzir ou interromper as consultas em segundo plano do Picalu ao YouTube (Painel > IA Inteligente).
- Para cada regra, escolha as superfícies e fontes do YouTube utilizadas (título e canal, categoria, descrições e etiquetas, miniaturas e fotogramas, legendas e transcrições) e se pausa vídeos durante a reprodução.
- Desative a compreensão por IA Inteligente e utilize apenas correspondência por palavras-chave, ou nunca transfira um pacote de modelos.
- Desative o registo de diagnóstico e limpe o histórico de Atividade e os registos de diagnóstico (Painel > Atividade e Diagnóstico).
- Limpe embeddings em cache ou elimine ficheiros de modelos transferidos (Painel > IA Inteligente, Modo Avançado).
- Elimine regras individuais ou todas as regras (Painel > Os Meus Tópicos).
- Limpe as preferências locais de tema e idioma do Site (`picalu_site_theme` e `picalu_site_lang`) a qualquer momento nas definições de dados do site do navegador.
- Desinstale o Picalu para remover tudo o que guardou.

## 14. Os Seus Direitos

A informação guardada pela extensão no seu dispositivo está sob o seu controlo e pode ser consultada, exportada ou eliminada através das opções da Secção 13; não podemos aceder-lhe nem eliminá-la por si porque não a detemos. Relativamente aos dados pessoais tratados no âmbito das Secções 9 e 10, pode ter o direito, consoante o local onde reside (incluindo na UE, no EEE e no Reino Unido), de aceder, retificar, apagar ou limitar a nossa utilização dos mesmos, de se opor, por motivos relacionados com a sua situação particular, ao tratamento baseado em interesses legítimos (Artigo 21.º do RGPD) e de receber os dados que forneceu num formato portável. Uma vez que não recebemos nem temos acesso aos registos do servidor do GitHub Pages (Secção 10.1), os pedidos relativos a esses registos de alojamento devem ser dirigidos ao GitHub nos termos da sua Declaração Geral de Privacidade.

Para exercer os seus direitos relativamente aos dados que detemos, contacte-nos através do endereço de e-mail acima. Tem igualmente o direito de apresentar uma reclamação junto de uma autoridade de controlo de proteção de dados, tal como o Garante per la protezione dei dati personali de Itália (https://www.garanteprivacy.it) ou a autoridade do local onde reside habitualmente, trabalha ou onde ocorreu uma alegada infração.

## 15. Segurança

A informação guardada pelo Picalu é protegida pelo perfil do seu navegador e pelo seu dispositivo. Qualquer pessoa com acesso ao perfil do seu navegador pode conseguir ver as suas regras e o seu histórico de Atividade, pelo que deverá proteger o seu dispositivo e perfil em conformidade. O Site é servido por HTTPS e todos os pedidos de rede efetuados pela extensão utilizam HTTPS.

## 16. Crianças

O Picalu é uma ferramenta para o público em geral e não se destina a crianças. Não recebemos conscientemente informação pessoal de crianças; se considerar que uma criança nos enviou informação pessoal, contacte-nos e procedemos à sua eliminação. A utilização do próprio YouTube continua sujeita aos requisitos de idade do YouTube.

## 17. Alterações a Esta Política

Se alterarmos a forma como o Picalu ou o Site tratam informação — por exemplo, adicionando funcionalidades pagas opcionais, publicidade ou qualquer nova ligação de rede — atualizaremos esta Política e a data de «Última atualização» e descreveremos a alteração de forma destacada no Picalu antes de produzir efeitos, solicitando o seu consentimento sempre que a lei ou a política da Chrome Web Store o exija. A versão em vigor é publicada no repositório do Picalu (github.com/st1vms/Picalu), no Site (https://picalu.app/privacy.html) e associada na ficha da Chrome Web Store.

## 18. Ausência de Afiliação

O Picalu é uma extensão independente e não é afiliado, aprovado nem patrocinado pela Google LLC ou pelo YouTube. YouTube é uma marca comercial da Google LLC.
