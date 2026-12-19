# Política de Privacidade do Picalu

**Data de vigência:** 18 de dezembro de 2026  
**Última atualização:** 18 de dezembro de 2026  
**Editor e controlador:** Stefano Raneri (estabelecido na Itália)  
**Contato:** stefano.maria.salvatore@gmail.com  

## 1. Resumo

Esta Política explica como o Picalu — tanto a extensão de navegador Picalu quanto o site do Picalu em https://picalu.app (o "Site") — trata as informações.

O Picalu é uma extensão de navegador para navegadores baseados em Chromium (Manifest V3) que filtra, destaca, remove duplicados e monitora o conteúdo do YouTube de acordo com as regras que você define. Ele não processa nenhuma página do YouTube até que você aceite seu aviso inicial selecionando "Concordar e continuar". Sua correspondência de palavras-chave e análise de IA rodam no seu dispositivo. Não operamos servidores para a extensão, e nem a extensão nem o Site contêm códigos de análise, telemetria ou publicidade. Nunca recebemos suas regras, seu histórico de atividade ou o conteúdo do YouTube que o Picalu analisa, e não vendemos nem compartilhamos essas informações.

Para funcionar, a extensão se conecta a dois serviços externos: ao YouTube, para buscar informações sobre os vídeos que você vê, e ao Hugging Face, somente se você optar por baixar um pacote de modelos da IA Inteligente. A Seção 6 explica o que cada um deles recebe. O Site é um site estático hospedado no GitHub Pages sem cookies nem rastreamento; a Seção 10 explica o que acontece quando você o visita.

## 2. Quem É Responsável por Esta Política

O Picalu e o Site são publicados por Stefano Raneri ("nós", "nos" ou "nosso"), estabelecido na Itália. Dúvidas sobre esta Política ou sobre nossas práticas de dados podem ser enviadas para stefano.maria.salvatore@gmail.com.

Como a extensão Picalu processa suas informações no seu próprio dispositivo, não coletamos nem armazenamos essas informações. Nos termos do Regulamento Geral sobre a Proteção de Dados da UE ("GDPR"), atuamos como controlador de dados apenas para os dados pessoais que você nos envia diretamente (Seção 9) e para disponibilizar o Site por meio do nosso provedor de hospedagem (Seção 10).

## 3. Informações que o Picalu Processa no Seu Dispositivo

**3.1 Suas regras e configurações.** Rótulos de tópicos, palavras-chave, nomes de canais, limites de correspondência, as superfícies e fontes do YouTube usadas por cada regra, cores de destaque, alternadores de regras integradas (como "Ocultar Vídeos/Shorts Patrocinados" e "Ocultar Conteúdo NSFW"), preferências da IA Inteligente e de hardware, configurações de rede (modos de Baixo Tráfego e Somente Dados da Página), preferências de interface (incluindo tema Claro/Escuro e preferência de idioma da interface) e um registro de que você aceitou o aviso inicial e quando.

**3.2 Conteúdo de páginas do YouTube e informações de vídeos.** Quando você navega em www.youtube.com, o Picalu lê as páginas do YouTube que você abre, incluindo os dados que essas páginas recebem do YouTube, para identificar os vídeos e Shorts exibidos. Para esses vídeos, processa IDs de vídeo, títulos, nomes e links de canais, descrições, tags, categorias, informações estruturadas (como jogo, programa, local e capítulos), legendas e transcrições, rótulos de restrição de idade e conteúdo patrocinado e miniaturas.

**3.3 Quadros de vídeo.** Quando uma regra está configurada para pausar e desfocar vídeos correspondentes durante a reprodução e a correspondência visual está ativa, o Picalu amostra quadros reduzidos do vídeo em reprodução nas páginas de reprodução do YouTube a uma taxa baixa (0,5 quadros por segundo por padrão, ajustável no Modo Avançado). Os quadros são analisados em memória e nunca são salvos.

**3.4 Conteúdo fornecido por você para testes.** No Sandbox de Regras ao Vivo (Modo Avançado), você pode colar um link do YouTube, inserir um título ou trecho de legenda ou selecionar um arquivo de imagem do seu computador para testar suas regras. O Picalu busca as informações públicas do vídeo vinculado no YouTube e analisa tudo no seu dispositivo. As imagens selecionadas por você não são enviadas para lugar nenhum.

**3.5 Informações que o Picalu gera.** O Picalu cria representações numéricas ("embeddings") de texto de vídeo, miniaturas, legendas, canais e suas regras, juntamente com pontuações e resultados de correspondência, para decidir o que ocultar, destacar ou pausar.

**3.6 Histórico de atividade e logs de diagnóstico.** Cada vez que o Picalu oculta, destaca ou pausa um vídeo, ele registra uma entrada local no histórico de Atividade com o ID do vídeo, título, nome do canal, a regra envolvida, o trecho correspondente e a pontuação, para que você veja por que ele agiu. O Picalu também mantém logs técnicos de diagnóstico, que você pode visualizar no Modo Avançado. O registro de diagnóstico vem ativado por padrão e pode ser desativado em Painel > Atividade e Diagnóstico. O Picalu foi projetado para que cookies, cabeçalhos de autenticação, chaves de API, URLs assinadas de legendas, consultas de pesquisa e outros parâmetros de URL, imagens ou quadros brutos, vetores de embedding e descrições ou transcrições completas não sejam gravados em nenhum dos dois registros.

## 4. Como o Picalu Usa Essas Informações

O Picalu usa as informações descritas acima apenas para fornecer os recursos que você vê na extensão: comparar vídeos com suas regras; ocultá-los, cobri-los, destacá-los, remover duplicados ou pausá-los; mostrar por que um vídeo correspondeu; exibir estatísticas da página; e ajudar você a diagnosticar problemas. Elas não são usadas para publicidade, criação de perfis ou qualquer finalidade alheia a esses recursos.

## 5. Onde as Informações São Armazenadas e por Quanto Tempo

Tudo o que o Picalu mantém fica armazenado no perfil do seu navegador no seu dispositivo:

- chrome.storage.local: suas regras, configurações, contagens acumuladas e—somente nas regras Ocultar em que você ativar expressamente "Lembrar vídeos revelados"—os IDs de vídeos do YouTube revelados manualmente para essa regra (limitados por regra e apagados imediatamente ao desativar a opção ou excluir a regra).
- IndexedDB: embeddings em cache dos vídeos encontrados por você (armazenados com cada ID de vídeo até o limite configurado por você, 5.000 vídeos por padrão), regras, canais e vetores âncora iniciais integrados de IA (mantidos localmente para recarregamentos rápidos); histórico de Atividade (até o limite configurado por você, 1.000 entradas por padrão); logs de diagnóstico (até 4.000 entradas por padrão); e dados temporários de progresso enquanto um pacote de modelos é baixado.
- Cache Storage: arquivos de modelos de IA baixados.
- localStorage: estado menor de interface, como sua preferência de tema Claro/Escuro (`ytai_ui_theme`), preferência de idioma da interface (`ytai_ui_lang`) e se o painel de Guia está recolhido.

Informações obtidas do YouTube também são mantidas brevemente em memória enquanto o Picalu é executado. Quadros e imagens são processados apenas em memória. As informações armazenadas permanecem até serem substituídas dentro desses limites, excluídas por você ou até você desinstalar o Picalu; seu navegador remove o armazenamento da extensão quando você a desinstala. Como o cache de embeddings e o histórico de Atividade listam vídeos que apareceram nas suas páginas do YouTube, eles refletem parte da sua navegação no YouTube.

## 6. Conexões de Rede

**6.1 YouTube.** Para avaliar os vídeos que aparecem nas suas páginas do YouTube e vídeos que você testa no Sandbox de Regras ao Vivo, o Picalu envia suas próprias requisições para youtube.com e i.ytimg.com, a partir do processo em segundo plano da extensão e de dentro da página do YouTube, para buscar informações públicas de vídeo, legendas ou transcrições e miniaturas. Essas requisições identificam os vídeos em questão. Por padrão, elas são enviadas sem os seus cookies do YouTube. O Picalu tenta novamente com os cookies do YouTube do seu navegador somente quando o YouTube rejeita uma requisição sem cookies para as legendas ou transcrição do vídeo que você está assistindo, ou para uma consulta no Sandbox de Regras ao Vivo iniciada por você; o YouTube pode associar essas novas tentativas à sua conta do YouTube ou do Google da mesma forma que as requisições feitas pela própria página do YouTube. Requisições de miniaturas são sempre enviadas sem cookies. O Picalu controla o ritmo das requisições e recua quando o YouTube sinaliza um limite de taxa. Para que o YouTube aceite as requisições enviadas do processo em segundo plano, o Picalu aplica uma regra de rede do navegador que define o endereço do YouTube como origem e referência. A regra abrange apenas os quatro endereços do YouTube que o Picalu usa para informações de vídeo, legendas e transcrições; aplica-se somente a requisições iniciadas pela própria extensão; não altera nenhuma requisição feita pelas suas abas do YouTube; e é removida enquanto o Picalu está pausado, antes de você aceitar o aviso inicial e no modo Somente Dados da Página. A Política de Privacidade do Google rege como o YouTube trata essas requisições.

**6.2 Modos de Baixo Tráfego e Somente Dados da Página.** O modo de Baixo Tráfego, ativado por padrão, aplica ritmo mais rigoroso e limites por página, analisa uma miniatura de capa por vídeo em vez de quatro quadros e pula consultas secundárias de informações para cards do feed. O modo Somente Dados da Página, desativado por padrão, interrompe as requisições em segundo plano para youtube.com para informações de vídeo e legendas e remove a regra de rede descrita na Seção 6.1, de modo que o Picalu se baseia nas informações já carregadas na página do YouTube. No modo Somente Dados da Página, o Picalu ainda pode buscar miniaturas em i.ytimg.com, solicitar legendas do vídeo que você está assistindo de dentro da página do YouTube e realizar consultas no Sandbox de Regras ao Vivo iniciadas por você. Você pode alterar ambos os modos em Painel > IA Inteligente.

**6.3 Hugging Face (versão da Chrome Web Store, somente se você escolher).** Se você clicar para baixar um pacote de modelos da IA Inteligente (EmbeddingGemma-300M e/ou SigLIP 2 Base), o Picalu baixa arquivos públicos do modelo diretamente do Hugging Face (huggingface.co e subdomínios de huggingface.co e hf.co). Como em qualquer site, o Hugging Face recebe seu endereço IP e informações padrão de requisição do navegador. Ele não recebe suas regras, suas informações do YouTube ou sua atividade. A própria política de privacidade do Hugging Face rege essas informações. Após o download, a IA Inteligente roda no seu dispositivo. Versões do Picalu compiladas com os modelos incluídos (compilações "integradas" ou *bundled*) não se conectam ao Hugging Face.

**6.4 Nenhuma outra conexão.** O Picalu não se conecta a nenhum servidor operado por nós e não utiliza serviços de análise, telemetria, relatório de falhas ou publicidade. Todas as suas requisições de rede utilizam HTTPS.

## 7. Compartilhamento de Informações

Não vendemos, alugamos nem compartilhamos suas informações, e o Picalu não as transfere a ninguém além das requisições ao YouTube e ao Hugging Face descritas na Seção 6. As informações só saem do seu dispositivo se você as exportar e optar por compartilhá-las.

## 8. Exportações que Você Cria

Você pode exportar suas regras como um arquivo JSON (Painel > Meus Tópicos) e, no Modo Avançado, exportar ou copiar um relatório de diagnóstico (Painel > Atividade e Diagnóstico). Um arquivo é criado somente quando você clica em Exportar ou Copiar, e nada é enviado automaticamente para nenhum lugar.

Um relatório de diagnóstico contém informações técnicas, incluindo a versão e compilação do Picalu, detalhes do navegador e sistema operacional, capacidades de processador, memória e gráficos, status de modelos de IA e cache, configurações, tempos, pontuações e mensagens de erro. Por padrão, IDs de vídeo, títulos, nomes e identificadores de canais, trechos correspondentes e os nomes e palavras-chave das suas regras são substituídos por pseudônimos unidirecionais gerados para aquela exportação (como `vid_*`, `chan_*`, `rule_*` e `kw_*`). Se você marcar "Incluir dados sensíveis", o relatório incluirá esses detalhes sem anonimização; essa opção vem desativada por padrão e é redefinida ao sair da página. Revise qualquer relatório antes de compartilhá-lo e não publique relatórios não anonimizados em locais públicos, como issues públicas no GitHub.

## 9. Informações que Você Nos Envia Diretamente

Se você entrar em contato conosco por e-mail, reportar um problema no GitHub ou falar conosco pela nossa comunidade no Discord, recebemos as informações que você escolher enviar, como seu endereço de e-mail, nome de usuário do GitHub ou Discord, sua mensagem e qualquer relatório de diagnóstico ou arquivo que você anexar. O fornecimento dessas informações é voluntário, embora seus dados de contato e o conteúdo da mensagem sejam necessários para que possamos responder ou investigar sua solicitação.

Usamos essas informações apenas para responder a você, investigar e corrigir o problema relatado e melhorar a confiabilidade do Picalu. Nossa base legal sob o GDPR é nosso interesse legítimo em dar suporte ao Picalu e responder à sua consulta, ou adotar medidas a seu pedido antes de celebrar ou executar um contrato (Artigo 6(1)(f) e Artigo 6(1)(b) do GDPR). Lemos um relatório de diagnóstico apenas quando você o envia para essa finalidade, e não utilizamos dados pessoais enviados por você para tomada de decisões automatizada ou criação de perfis na acepção do Artigo 22 do GDPR.

E-mails de suporte enviados para stefano.maria.salvatore@gmail.com são processados por meio do serviço Gmail da Google LLC, que atua como nosso provedor de hospedagem de e-mail. Mantemos correspondência direta por e-mail apenas pelo tempo necessário para atender à sua solicitação e eventual acompanhamento — excluindo normalmente e-mails de suporte resolvidos em até 12 meses — salvo quando um prazo maior for necessário para estabelecer, exercer ou defender direitos legais.

O conteúdo que você publica em issues públicas no GitHub ou em canais comunitários do Discord fica visível para outros usuários e também é regido pela Declaração Geral de Privacidade do GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) ou pela Política de Privacidade do Discord (https://discord.com/privacy), conforme aplicável. Não publique relatórios de diagnóstico não anonimizados ou informações privadas em issues públicas do GitHub nem em canais comunitários do Discord.

## 10. O Site do Picalu (picalu.app)

**10.1 Hospedagem e logs do servidor.** O Site em https://picalu.app é um site estático hospedado diretamente no GitHub Pages, um serviço de hospedagem operado pela GitHub, Inc. (Estados Unidos), sem nenhuma CDN ou proxy separado operado por nós. Quando você visita o Site, seu navegador se conecta diretamente ao GitHub Pages, que recebe e pode registrar temporariamente seu endereço IP e metadados padrão de requisição HTTP (como o caminho solicitado, data e hora, URL de referência e user agent do navegador) para entregar as páginas, prevenir abusos e manter a segurança e confiabilidade do serviço de hospedagem. Não recebemos nem temos acesso a esses logs de servidor. A disponibilização do Site via GitHub Pages baseia-se em nosso interesse legítimo em fornecer documentação do projeto e links de download de forma segura e confiável (Artigo 6(1)(f) do GDPR). O tratamento de logs de hospedagem pelo GitHub é descrito em detalhes na Declaração Geral de Privacidade do GitHub (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

**10.2 Sem cookies, rastreadores ou ativos de terceiros.** O Site não define cookies e não utiliza análises, telemetria, scripts de publicidade, pixels de rastreamento, incorporações externas ou CDNs remotas de fontes ou ativos. O simulador interativo do Site roda inteiramente no seu navegador usando dados de exemplo integrados e não envia nenhuma informação para lugar nenhum.

**10.3 Preferências locais de tema e idioma.** Se você alternar entre o modo Escuro e Claro ou selecionar um idioma de exibição no Site, suas escolhas são salvas no `localStorage` do seu navegador sob as chaves `picalu_site_theme` e `picalu_site_lang` para que o site lembre sua aparência e idioma preferidos entre visitas (o descarte pontual da sugestão de idioma é mantido apenas no `sessionStorage` para a aba atual). Esse armazenamento é estritamente funcional, nunca sai do seu dispositivo, não é usado para rastreamento e pode ser limpo a qualquer momento nas configurações de dados do site do seu navegador.

**10.4 Links externos.** O Site traz links para serviços externos como GitHub, Discord, Chrome Web Store e os termos do Gemma do Google. Ao seguir um link externo, a política de privacidade daquele serviço de terceiros rege a sua visita.

## 11. Transferências Internacionais de Dados

A GitHub, Inc. (que opera o GitHub Pages e o GitHub Issues), a Google LLC (que opera o Gmail) e a Discord Inc. (caso você entre em contato conosco via Discord) têm sede nos Estados Unidos. Assim, quando você visita o Site ou nos envia consultas por esses canais conforme descrito nas Seções 9 e 10, dados pessoais podem ser transferidos e processados em países fora do Espaço Econômico Europeu ("EEE") e do Reino Unido.

Esses provedores de serviço contam com salvaguardas de transferência reconhecidas nos termos do Capítulo V do GDPR, incluindo certificação no EU–US Data Privacy Framework (e sua extensão do Reino Unido, quando aplicável) e/ou as Cláusulas Contratuais Padrão da Comissão Europeia. Mais detalhes estão disponíveis na documentação de privacidade de cada provedor:

- GitHub: https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement
- Google (Gmail / YouTube): https://policies.google.com/privacy
- Discord: https://discord.com/privacy
- Hugging Face (downloads opcionais de modelos da IA Inteligente na extensão): https://huggingface.co/privacy

## 12. Política de Dados de Usuário da Chrome Web Store

O uso das informações recebidas das APIs do Google seguirá a Política de Dados de Usuário da Chrome Web Store, incluindo os requisitos de Uso Limitado. Em especial:

- O Picalu usa os dados apenas para fornecer e melhorar sua finalidade única: filtrar e destacar conteúdo do YouTube de acordo com as regras que você define.
- Os dados não são transferidos a terceiros, exceto as requisições ao YouTube e ao Hugging Face necessárias para essa finalidade (Seção 6).
- Os dados nunca são vendidos; nunca são usados nem transferidos para publicidade personalizada; nunca são transferidos para plataformas de publicidade, corretores de dados ou outros revendedores de informações; e nunca são usados para avaliar capacidade de crédito ou fins de empréstimo.
- Não lemos seus dados, exceto um relatório de diagnóstico ou outra informação que você escolha nos enviar para suporte (Seção 9).

## 13. Suas Escolhas

- Desligue o Picalu a qualquer momento usando sua chave principal.
- Use o modo de Baixo Tráfego (ativado por padrão) ou o modo Somente Dados da Página para reduzir ou interromper as consultas em segundo plano do Picalu ao YouTube (Painel > IA Inteligente).
- Para cada regra, escolha as superfícies e fontes do YouTube utilizadas (título e canal, categoria, descrições e tags, miniaturas e quadros de vídeo, legendas e transcrições) e se ela pausa vídeos durante a reprodução.
- Desative a compreensão por IA Inteligente e use apenas correspondência por palavras-chave, ou nunca baixe um pacote de modelos.
- Desative o registro de diagnóstico e limpe o histórico de Atividade e os logs de diagnóstico (Painel > Atividade e Diagnóstico).
- Limpe embeddings em cache ou exclua arquivos de modelos baixados (Painel > IA Inteligente, Modo Avançado).
- Exclua regras individuais ou todas as regras (Painel > Meus Tópicos).
- Limpe as preferências locais de tema e idioma do Site (`picalu_site_theme` e `picalu_site_lang`) a qualquer momento nas configurações de dados do site do navegador.
- Desinstale o Picalu para remover tudo o que ele armazenou.

## 14. Seus Direitos

As informações armazenadas pela extensão no seu dispositivo estão sob seu controle e podem ser visualizadas, exportadas ou excluídas pelas opções da Seção 13; não podemos acessá-las nem excluí-las por você porque não as possuímos. Para dados pessoais tratados em conexão com as Seções 9 e 10, você pode ter o direito, dependendo de onde mora (incluindo na UE, no EEE e no Reino Unido), de acessar, corrigir, excluir ou restringir nosso uso deles, de se opor, por motivos relacionados à sua situação particular, ao tratamento baseado em interesses legítimos (Artigo 21 do GDPR) e de receber dados fornecidos por você em formato portável. Como não recebemos nem temos acesso aos logs de servidor do GitHub Pages (Seção 10.1), solicitações referentes a esses logs de hospedagem devem ser direcionadas ao GitHub sob sua Declaração Geral de Privacidade.

Para exercer seus direitos em relação aos dados que mantemos, entre em contato conosco pelo e-mail acima. Você também tem o direito de apresentar uma reclamação a uma autoridade supervisora de proteção de dados, como o Garante per la protezione dei dati personali da Itália (https://www.garanteprivacy.it) ou a autoridade do local onde reside habitualmente, trabalha ou onde ocorreu uma suposta violação.

## 15. Segurança

As informações armazenadas pelo Picalu são protegidas pelo perfil do seu navegador e pelo seu dispositivo. Qualquer pessoa com acesso ao perfil do seu navegador pode conseguir ver suas regras e seu histórico de Atividade, portanto proteja seu dispositivo e perfil adequadamente. O Site é servido via HTTPS e todas as requisições de rede feitas pela extensão usam HTTPS.

## 16. Crianças

O Picalu é uma ferramenta para o público em geral e não é direcionada a crianças. Não recebemos conscientemente informações pessoais de crianças; se você acredita que uma criança nos enviou informações pessoais, entre em contato conosco e nós as excluiremos. O uso do próprio YouTube continua sujeito aos requisitos de idade do YouTube.

## 17. Alterações nesta Política

Se alterarmos a forma como o Picalu ou o Site tratam informações — por exemplo, adicionando recursos pagos opcionais, publicidade ou qualquer nova conexão de rede — atualizaremos esta Política e sua data de "Última atualização" e descreveremos a mudança com destaque no Picalu antes de entrar em vigor, solicitando seu consentimento quando a lei ou a política da Chrome Web Store exigir. A versão vigente é publicada no repositório do Picalu (github.com/st1vms/Picalu), no Site (https://picalu.app/privacy.html) e vinculada na ficha da Chrome Web Store.

## 18. Ausência de Afiliação

O Picalu é uma extensão independente e não é afiliado, endossado nem patrocinado pela Google LLC ou pelo YouTube. YouTube é uma marca comercial da Google LLC.
