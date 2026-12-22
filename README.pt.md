<p align="center">
  <img src="macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_1024.png" width="120" alt="Pupu">
</p>

<h1 align="center">Pupu</h1>

<p align="center">
  <b>Um agente de IA pessoal e de código aberto que vive na sua área de trabalho do macOS.</b><br>
  Mascote de desktop com memória de longo prazo, tarefas agendadas, controle do computador e plugins MCP,
  rodando no modelo que você escolher.
</p>

<p align="center">
  <img alt="release" src="https://img.shields.io/badge/release-0.1.32-8b5cf6">
  <img alt="platform" src="https://img.shields.io/badge/platform-macOS%2015%2B%20%C2%B7%20Apple%20Silicon-1f6feb">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-2ea043">
  <img alt="flutter" src="https://img.shields.io/badge/Flutter-Dart-027dfd">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.es.md">Español</a> · <b>Português</b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#capturas">Capturas</a> ·
  <a href="#no-que-o-pupu-e-diferente">Diferenças</a> ·
  <a href="#três-formas">Formas</a> ·
  <a href="#vários-computadores-um-painel">Painel</a> ·
  <a href="#recursos">Recursos</a> ·
  <a href="#espaços--aplicativos-que-se-mantêm-sozinhos">Espaços</a> ·
  <a href="#arquitetura">Arquitetura</a> ·
  <a href="#desenvolvimento">Compilar</a> ·
  <a href="#dados-e-permissões">Permissões</a> ·
  <a href="#acesso-pelo-celular">Celular</a> ·
  <a href="#conversa-pelo-wechat">WeChat</a> ·
  <a href="#linux">Linux</a> ·
  <a href="#licença">Licença</a>
</p>

---

## Capturas

<p align="center">
  <img src="docs/screenshots/desktop-compact-en.png" width="46%" alt="O cartão compacto na área de trabalho">
  <img src="docs/screenshots/desktop-expanded-en.png" width="46%" alt="A conversa expandida com a lista de tarefas">
</p>

## No que o Pupu é diferente

Quase todo assistente de IA é uma aba que você abre. O Pupu é um **companheiro de IA com foco local** que fica na área de trabalho em forma de personagem pequeno, e guarda justamente o que as outras ferramentas jogam fora:

- **É um mascote de desktop, não uma janela de chat.** Um personagem arrastável, que espia pela borda das janelas, se anima enquanto trabalha e só abre a conversa quando você clica.
- **Memória de longo prazo que sobrevive a reinícios.** SQLite local com referência de origem, escopos por projeto e histórico de substituição. Dá para inspecionar, editar, fixar ou esquecer qualquer fato.
- **Tarefas agendadas de verdade, não só lembretes.** Deixe rodar algo toda manhã, mantendo aprovações e checkpoints durante a espera, e recuperando com cautela quando um passo falha.
- **Controle real do computador.** Pastas autorizadas, comandos em sandbox com aprovação por comando, controle do desktop e do navegador, busca na web e clima.
- **Plugins via MCP.** Traga ferramentas e skills de terceiros pela Central de capacidades e desligue qualquer uma sem desinstalar nada.
- **O modelo que você quiser.** A configuração é conversada; as chaves ficam no Keychain do macOS, separadas do histórico.
- **Também pelo celular.** O mesmo harness do Mac serve um chat web móvel: mesmas sessões, mesma memória, mesmas permissões.
- **Espaços: aplicativos que se mantêm sozinhos.** Veja [abaixo](#espaços--aplicativos-que-se-mantêm-sozinhos).

Tudo roda na sua máquina. Sem conta, sem backend hospedado e sem telemetria.

## Três formas

O Pupu vive na área de trabalho em três formas. Alternar entre elas mantém a conversa, a memória e as permissões:

- **Mascote de área de trabalho** — um personagem pequeno que fica na área de trabalho e espia pela borda. Clique para abrir um cartão de conversa compacto.
- **Ilha** — uma faixa fixada no topo da tela, como um item de status. Clique para abrir a conversa, clique de novo para recolher.
- **Janela grande** — a janela completa, com a barra lateral de sessões, o histórico e a lista de tarefas.

As três leem as mesmas sessões, a mesma configuração de modelo e as mesmas permissões. Trocar de forma não cria um segundo agente.

## Vários computadores, um painel

Instale o Pupu em cada Mac e você terá tantos Pupus quantos computadores. Cada um é seu próprio agente — suas sessões, sua memória, suas permissões —, não uma janela para um único cérebro remoto.

A página `http://127.0.0.1:39431/hub` reúne todos: quais estão on-line, qual está executando um turno, quando cada um foi usado pela última vez. Dá para renomear, remover ou reconectar uma máquina cujo túnel mudou de endereço. Clique num cartão e você entra na conversa daquela máquina; a página da conversa mantém um atalho de volta ao painel.

<p align="center">
  <img src="docs/screenshots/hub-en.png" width="86%" alt="O painel com quatro máquinas, uma executando um turno e outra off-line">
</p>

A página escuta apenas no loopback e não pede conta. Ela não alcança nada além das máquinas que este Mac já emparelhou, e uma máquina desligada aparece off-line: nada fica acumulado para ela.

## Recursos

- **Live 2.0 — voz em tempo real nativa e um agent em segundo plano.** O Live começa só com voz, com compartilhamento de tela e controle do computador como interruptores separados. Pode conectar direto ao OpenAI Realtime, Gemini Live ou Qwen Realtime, ou usar o pipeline de voz local padrão com melhor detecção de fim de frase e vozes do sistema de maior qualidade. Tarefas demoradas podem ser entregues a um agent em segundo plano enquanto você continua falando; o Live anuncia o resultado em voz alta quando termina.
- **Modo Live.** Toque no botão Live do compositor e fale enquanto o Pupu observa a janela ativa e age nela — clique, rolagem, digitação e atalhos, preferindo elementos de acessibilidade a coordenadas adivinhadas. Responde em voz alta, fica em um painel flutuante arrastável sempre no topo, pergunta antes de ações irreversíveis e roda com modelos de streaming comuns, sem um modelo de áudio em tempo real. A voz fica no dispositivo, com reconhecimento automático de chinês e inglês.

- Um personagem de área de trabalho arrastável, que espia pela borda e assume uma pose de digitação enquanto trabalha.
- Um cartão de conversa compacto e uma janela redimensionável com histórico, renomeação, Markdown, seleção e cópia.
- Um modo ilha no topo da tela que compartilha conversas e preferências com a janela principal.
- Interface em chinês simplificado e tradicional, inglês, espanhol, português, japonês e coreano, seguindo o idioma do Mac ou do navegador.
- Configuração do modelo por conversa. As chaves de API ficam no chaveiro do macOS, separadas do histórico.
- Personalidade, memória e sessões persistentes, além de lembretes e ações agendadas.
- O Mac e a web emparelhada compartilham o mesmo "centro de capacidades": ativadas por padrão, revogáveis uma a uma.
- Acesso a pastas autorizadas, comandos de projeto com aprovação, busca na web e clima.
- Controle do computador e do navegador só quando ativado; os permissões do macOS são pedidas conforme a função usada.
- Delegação opcional de tarefas para sessões do Codex existentes ou novas, com o resultado voltando para a sessão do Pupu que pediu.
- Reconhecimento de voz local com Apple Speech: o áudio não é gravado nem enviado ao modelo.
- A caixa de entrada tem dois modos: **plano** deixa o turno em somente leitura para olhar antes de agir, e **refletir** escreve três rascunhos antes de responder. A mensagem enviada fica marcada com o modo.
- Tarefas de várias etapas têm uma lista. Quem mantém é o assistente; a faixa acima da conversa mostra o andamento e o passo atual, e ao abrir aparecem o estado de cada item, com o travado destacado à parte.
- A barra lateral busca sessões por título ou pelo que foi dito e abre a conversa direto do resultado.
- Canais de WeChat e WeCom: conecte um WeChat pessoal lendo um QR code, ou um bot inteligente da WeCom com ID e segredo, e converse pelo celular — texto, voz (transcrita), imagens e arquivos — e receba aí os lembretes de tarefas.
- Edição Linux independente: o mesmo harness roda sem janela com Docker Compose ou Node.js 24, com pareamento pelo navegador, configuração do modelo na web, pasta de trabalho, envio de documentos, Espaços e os mesmos canais.

Esta é a versão para macOS (também há uma [edição Linux](#linux) independente). A móvel está no plano; o tempo de execução nativo do desktop não pode ser levado como está para o celular.

A versão de teste atual é para **Apple Silicon, macOS 15 ou superior**. Máquinas Intel não executam o tempo de execução incluído. A versão de teste tem assinatura temporária e não é notarizada: instalação e limites estão no [guia da versão de teste](docs/PILOT-GUIDE.md). Compilar não significa ter testado numa máquina limpa.

## Espaços — aplicativos que se mantêm sozinhos

<p align="center">
  <img src="docs/screenshots/space-dashboard-en.png" width="86%" alt="Um Espaço aberto no Pupu: um painel local com clima e notícias de tecnologia">
</p>

Um **Espaço** é uma pasta local com um `index.html` que o Pupu registra como pequeno aplicativo. Painéis, relatórios e páginas de ferramentas moram ali, e o Pupu as abre em janela própria.

O diferente vem agora: um Espaço pode carregar um **script de atualização**. Declare no `pupu.json` da pasta, ligue uma tarefa agendada, e o aplicativo se mantém em dia sozinho: busca os dados, reconstrói a página, e o ponto na barra lateral só aparece quando o conteúdo realmente mudou.

```json
{ "refresh": "refresh.mjs", "tasks": ["<id da tarefa agendada>"] }
```

Então você pede «um painel com o clima e as notícias de tecnologia de hoje, atualizado toda manhã» e fica com um aplicativo local real e editável, não com uma resposta descartável: seus arquivos, seu editor, seu git. O Pupu registra a pasta; nunca copia nem toma posse dos seus arquivos, e remover um Espaço não apaga o diretório a menos que você peça isso explicitamente.

As páginas recebem uma ponte `window.pupuSpace` para disparar a própria atualização, informar o que o usuário está vendo ou executar uma tarefa declarada.

## Desenvolvimento

É preciso macOS, Xcode com as ferramentas de linha de comando, uma versão compatível do SDK do Flutter e Node.js para instalar as dependências do harness. As versões das ferramentas estão fixadas na configuração do projeto e nos arquivos de trava.

Os scripts usam o Flutter em `.dev/flutter` e deixam o cache de desenvolvimento e os artefatos temporários em `.dev/`. Coloque ali um SDK do Flutter existente antes de usar os scripts. Essas cadeias de ferramentas e caches locais não entram no repositório.

Na raiz do repositório:

```sh
./scripts/flutterw pub get
npm --cache "$PWD/.dev/cache/npm" --prefix harness ci --ignore-scripts
./scripts/flutterw analyze
./scripts/flutterw test
bash -c 'source scripts/dev-env.sh; node --test --test-concurrency=4 harness/test/*.test.mjs'
./scripts/build.sh
./scripts/run.sh
```

Compilar, substituir o app em execução e reiniciar:

```sh
./scripts/update.sh
```

Antes de reiniciar, termine o que estiver fazendo e salve os rascunhos não enviados. Uma falha de compilação não fecha o app em execução, e o script de atualização também não mata um processo que não saiu direito.

A compilação de distribuição vai para `build/macos/Build/Products/Release/pupu.app`. O script reaproveita a mesma saída e apaga os artefatos antigos ao terminar bem; as cadeias de ferramentas e caches reutilizáveis ficam em `.dev/`.

## Arquitetura

```text
Interface Flutter -> camada de execução do agente -> provedor do modelo
                        |                     |
                   dados locais        ferramentas aprovadas
```

- `lib/pupu/`: desenho e animação do personagem.
- `lib/main.dart`: interação de área de trabalho e interface da conversa.
- `lib/agent/companion_harness.dart`: a fronteira de interface independente do modelo.
- `lib/agent/pi_harness.dart`: comunicação com o processo harness incluído.
- `harness/`: sessões PI, registro de capacidades, memória, tarefas agendadas e ferramentas.
- `macos/Runner/`: janela nativa, permissões, voz e integração com o sistema.

O app de macOS inclui um tempo de execução Node para o harness, mas **não** o SDK do Dart. Alterar arquivos Dart exige só edição de texto; para rodar Dart ou Flutter é preciso ter a cadeia de ferramentas naquela máquina.

## Dados e permissões

Personalidade, memória, configuração do modelo, sessões, tarefas agendadas e recibos ficam na pasta de dados do app; as chaves de API no chaveiro. Apagar artefatos de desenvolvimento não apaga os dados do app.

A memória de longo prazo usa SQLite local, com referência de origem, escopo de projeto, histórico de substituições e busca limitada por palavras-chave. A página de memória permite buscar, ver a origem, editar, fixar e esquecer. A memória antiga em JSON é migrada no primeiro início; fatos sem origem são marcados como legacy. "Esquecer" apaga o fato e sua cadeia de substituições, sem tocar no histórico de conversa nem em cópias externas. Não há extração de perfil nem serviços vetoriais ativados por padrão. O nome e o idioma de resposta salvos explicitamente contam como memória fixada e, dentro da regra de quatro itens e do limite de tamanho, acompanham sempre os pedidos que precisam deles; ao exceder, a escrita é recusada sem mexer no que existe, e é possível desafixar. O desenho e os limites de aceitação estão em [local memory v1](docs/memory-v1.md).

Várias pastas podem ser autorizadas e conferidas nos ajustes. Remover a autorização só retira a permissão, não apaga arquivos; autorizar uma pasta pai pode continuar cobrindo as subpastas.

Comandos de projeto têm seu próprio fluxo de aprovação e confiança. O diretório de trabalho atual **não** é uma fronteira de segurança por si só. O app não isola cada ferramenta com o App Sandbox do macOS: as permissões nativas e os limites de cada ferramenta continuam valendo. Não autorize projetos nem comandos em que você não confia.

Os comandos rodam por padrão sob o isolamento do Seatbelt. `run_command` pode pedir explicitamente `execution: "host"` para serviços do sistema ou acesso fora do sandbox. O host nativo pergunta à parte e mostra o comando completo, o diretório de trabalho e o alcance ampliado. O modo host roda como o usuário atual, sem elevar privilégios e sem manter os limites de arquivo do sandbox. Um comando que falhou dentro do sandbox não é repetido automaticamente fora. O diretório de trabalho continua precisando ser uma pasta autorizada, e tempo limite, cancelamento, teto de saída e filtragem de chaves de ambiente seguem valendo.

As aprovações nativas e do celular oferecem "só desta vez" e um "sempre permitir" com nome explícito. A confiança de comandos host vale para a raiz do projeto e suas subpastas, e não herda a confiança anterior de pastas do sandbox. A leitura e o controle normais da área de trabalho podem ser confiados por app instalado, independentemente de elementos, argumentos, janelas e números de processo que mudam; o identificador e o caminho do app, o provedor e a capacidade de imagem continuam sendo condições. Scripts, componentes de instalação, encerramento de processos e ações globais não ligadas a um objeto concreto seguem sendo aprovados a cada vez. Uma permissão precisa já dada não é ampliada em silêncio; mudar o alcance exige consentimento explícito.

Os interruptores de recursos, o impacto do agendamento e as convenções de extensão estão no [centro de capacidades](docs/ABILITY-CENTER.md); a política de aprovação e o alcance da validação, em [aprovações de execução](docs/EXECUTION-APPROVALS.md). O Mac e a web emparelhada compartilham o mesmo registro de permissões e ambos podem revogar nos ajustes. Remover uma pasta de projeto também remove a permissão de comandos host dele. Revogar só afeta aprovações seguintes; **parar** é o que interrompe uma tarefa em andamento. O consentimento de privacidade e do chaveiro do macOS continua sendo decidido pelo sistema.

O controle do computador exige escolher um alvo e confirmar. Existir a ferramenta não significa que a permissão foi dada: também depende das permissões do sistema, dos apps instalados, da capacidade do modelo e do suporte do provedor.

A estrutura de parâmetros, o resumo de capacidades e o uso de cada ferramenta são gerados a partir do registro vigente; detalhes e exemplos podem ser pedidos quando fizerem falta, em [descrição de capacidades](docs/CAPABILITIES.md).

## Comportamento da conversa e das tarefas

Enter envia e Shift+Enter quebra a linha. Com a caixa vazia, as setas para cima e para baixo trazem a última fala. As ações rápidas preservam o rascunho e os anexos não enviados e ficam desativadas enquanto trabalha.

Tarefas de várias etapas ficam numa lista (`update_plan`), em que cada passo é pendente, em andamento, concluído ou bloqueado. Enquanto houver passo inacabado, o turno segue em frente e não para no meio; ele só encerra quando a lista está completa, quando o que resta espera algo seu, ou quando dá várias voltas no mesmo lugar. "Bloqueado" significa que aquele passo precisa de algo que está na sua mão, e isso é dito com honestidade em vez de tentar de novo em silêncio.

Ocultar a janela apenas oculta; não interrompe tarefas em segundo plano. Para sair, use "Sair" no menu. Depois de reiniciar, o histórico continua lá. A compactação do contexto do modelo não apaga a conversa visível nem a memória persistente; o orçamento de compactação depende do modelo configurado e da política do app.

Quando um pedido falha e é repetido com um novo, o reaproveitamento de resultados de ferramentas já obtidos tem o teto de tentativas do PI. Um comando já executado não é reproduzido sozinho. Ao falhar, fica uma nota curta de interrupção na sessão original, sem despejar a saída do comando na conversa; veja [recuperação de comandos](docs/COMMAND-RECOVERY.md).

Se o modelo entrar em repetição e encher a tela com a mesma frase, o turno é interrompido ativamente e deixa uma linha de explicação, em vez de deixar a interface inundar.

Uma tarefa agendada não morre quando uma busca web, do tempo ou uma leitura de página falha: o erro volta ao modelo como erro de ferramenta para tentar outra fonte, e o resultado entregue é marcado como não verificado em vez de dado como concluído.

## Integração com o Codex

A delegação configurável está em [integração com o Codex](docs/CODEX-INTEGRATION.md). Exige o Codex instalado e com sessão iniciada nessa máquina; as credenciais não são copiadas para este repositório.

A linha de comando de colaboração local entrega uma mensagem a uma sessão existente do Pupu sem tocar na interface:

```sh
./scripts/pupu sessions
./scripts/pupu notify --session PUPU_SESSION_ID --message-file MESSAGE_FILE --request-id UNIQUE_ID
./scripts/pupu status UNIQUE_ID
```

Esses avisos são dados de documentos de colaboração externos, não uma nova permissão do usuário. As permissões de arquivos e comandos seguem sujeitas à mesma autorização e aprovação. A colaboração de revisão limita o alcance aos diretórios autorizados escolhidos, mas não autoriza por si só mesclar, implantar ou enviar.

Sob o mesmo usuário, uma ponte de eventos pode vincular sessões existentes do Pupu a sessões do Codex. O vínculo só é configurado localmente; a configuração do produto não inclui identificadores de sessão de um desenvolvedor. A instalação e o estado da ponte ficam em `.dev/`.

A ponte observa sobretudo eventos do sistema de arquivos e do estado da área de trabalho, e só faz verificações somente leitura, com recuo, quando há recibos pendentes. Fila vazia não dispara verificações nem pedidos ao modelo. Em estados de erro terminal conhecidos, recibos novos podem ser aceitos pela via de admissão da própria área de trabalho; em execução ou estado desconhecido, ela espera. Uma mudança no protocolo interno da área de trabalho pode exigir atualizar o adaptador.

Com `scripts/pupu codex-status <request-id>` (ou a ferramenta `codex_delivery_status`) dá para distinguir entre destino indisponível, sessão ocupada, entregue sem leitura e entrega de resultado incerto. Se faltar o destino, ele é redescoberto numa conexão nova e o recibo mantém o alvo e o identificador originais. A ponte não cria uma sessão de desktop inexistente: se a área de trabalho disser repetidamente que não há destino, recupere ou reinicie aquele cliente e abra a sessão original; não abra outra para reenviar.

`queued` é enfileirado localmente, `delivered` é recebido pela área de trabalho e `received` é lido e confirmado explicitamente. Uma entrega incerta fica pendente e não é reproduzida sozinha. Nenhum desses estados significa que a mudança foi revisada ou aceita.

## Acesso pelo celular (prévia)

O Pupu pode servir o chat web para o celular a partir **do mesmo processo harness do Mac**, compartilhando histórico, configuração do modelo, autorizações de pastas e limites de ferramentas. O chat remoto não cria um segundo agente nem deixa dois processos escreverem ao mesmo tempo nos arquivos de sessão. O celular carrega primeiro as 60 mensagens mais recentes e pede as anteriores por páginas. O catálogo de capacidades indica que o canal é a web emparelhada e passa pela ponte de aprovação nativa, então uma confirmação remota não é tomada por conteúdo web não confiável.

1. No Mac, abra **Ajustes → Conexão remota do celular** e ative o acesso web.
2. Toque em **Gerar um link temporário para o celular** e abra esse endereço HTTPS no celular.
3. Digite o código de emparelhamento de 12 caracteres que o Mac mostra. Vale 5 minutos e uma única vez. No celular você escolhe sessão longa (padrão) ou de 24 horas; as duas são revogadas pelo Mac. Apagar os dados do navegador exige emparelhar de novo.
4. Escolha uma sessão existente e continue. Pedidos de comando, pastas e controle da área de trabalho são aprovados dentro da sessão web. Ao escolher uma janela, vão junto o título do app e o identificador, e antes de executar o Mac confere o alvo de novo.

O serviço escuta apenas em `127.0.0.1:39431`, e o conector Cloudflare de versão fixa incluído abre o túnel por conta própria. Não é preciso abrir portas no roteador nem instalar serviço do sistema. O conector é baixado das versões oficiais da Cloudflare no empacotamento, verificado contra um SHA-256 fixo e colocado apenas no diretório de desenvolvimento ignorado e no pacote mais recente do app, com a licença distribuída junto.

Sem domínio, usa-se o [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/): ao reiniciar o conector o domínio muda e a disponibilidade não é garantida. O Quick Tunnel não suporta SSE, então o cliente consulta um buffer de eventos limitado por cursor. Para um endereço fixo, configure um túnel nomeado e um domínio HTTPS, aponte-o ao serviço local de loopback e coloque essa origem HTTPS exata nos ajustes remotos do Pupu. O identificador do túnel, o token e o domínio são configuração local e **nunca** devem ir para o repositório.

Mesmo sabendo o endereço, o emparelhamento é obrigatório. O servidor usa cookies HttpOnly + SameSite (com Secure em HTTPS), validação exata de Host e Origin, proteção CSRF, limite de tentativas de emparelhamento e CSP estrita. Só o hash do token é persistido. O código de emparelhamento e as chaves do modelo não aparecem na API de estado web. A confirmação da camada de aplicação se ata ao dispositivo que pediu e àquele turno, expira em quatro minutos e serve uma única vez. As verificações de pastas e alvos do Mac rodam de novo depois da aprovação. A confiança de pastas e a confiança precisa de operações são compartilhadas entre o Mac e o celular, e o que já foi autorizado evita perguntas repetidas; comandos host nunca herdam a confiança de pastas.

A admissão de tarefas é gravada em disco antes do despacho. Um request id repetido devolve o recibo original; reconectar não reenvia tarefas nem chamadas de ferramenta. Os pedidos pendentes do navegador mantêm o identificador. Depois de reiniciar o harness, uma admissão inacabada é tratada como interrompida e não é reproduzida. O celular só para a execução que iniciou, sem afetar outro turno no Mac.

**Limites**: o Mac precisa estar ligado, sem dormir e com o Pupu em execução. As permissões do sistema do macOS (acessibilidade, gravação de tela, o primeiro diálogo do chaveiro) são dadas no Mac; uma confirmação web não substitui o consentimento da Apple. O controle da área de trabalho pode exigir a sessão gráfica desbloqueada. Esta prévia continua sessões existentes e aceita Markdown básico, mas não é espelhamento de tela, e ainda não há envio de anexos nem configuração de modelo ou chaves na web. Tarefas longas no harness compartilhado serializam as seguintes, mas o histórico continua legível.

## Conversa pelo WeChat

Em **Ajustes → Canais de notificação**, a linha do WeChat mostra um QR code: leia com o WeChat e confirme no celular. O Pupu deste Mac vira um contato privado do WeChat, onde você manda texto, voz (transcrita pelo WeChat), imagens e arquivos — e para onde também vão os lembretes de tarefas. A linha da WeCom conecta um bot inteligente pelo Bot ID e segredo numa conexão persistente.

Os canais são opcionais e independentes: cada um tem a própria conversa, mas compartilham memória, arquivos e permissões. Não é preciso URL pública de callback. **Desconectar** guarda credenciais e histórico para reconectar; **Esquecer** apaga as credenciais locais mas mantém o histórico. A plataforma pode recusar um envio proativo — confira o estado de entrega na página de tarefas.

## Linux

O harness do Pupu também roda sozinho no Linux, com interface no navegador em vez de janela: Docker Compose ([`linux/compose.yaml`](linux/compose.yaml)) ou Node.js 24, pareado pelo navegador com um código de administrador, modelo configurado na web, além de pasta de trabalho, envio de documentos, Espaços, canais WeCom e WeChat e comandos somente leitura com confirmação por comando. Cada instância Linux tem as próprias sessões, memória e tarefas e não sincroniza com um Mac. Instalação, notas de segurança e a lista completa de operações suportadas estão em [linux/README.md](linux/README.md).

## Higiene do repositório

Não faça commit de dados do app, exportações de sessão, chaves de API, caminhos locais do desenvolvedor, configuração local de retorno de chamada, SDK nem artefatos de compilação. Não coloque notas específicas de uma máquina nem artefatos de teste em documentos versionados, e use caminhos relativos ou marcadores neutros nos exemplos públicos.

## Desenvolvimento de interface

Antes de mudar a interface, leia o [guia de UI](docs/ui-system.md). Os tokens compartilhados, o tema e os painéis, avisos, selos, superfícies de entrada e ações rápidas reutilizáveis ficam em `lib/ui/pupu_ui.dart`, e os componentes de cada função devem reutilizá-los; exceções vão para o guia, sem introduzir outra paleta ou forma de interação local. `test/ui_system_test.dart` cobre hover, controles desativados e foco multilinha, e desenha prévias compactas e expandidas. A folha de estilo da web usa as variáveis semânticas correspondentes e alvos de toque maiores.

As ações agendadas da área de trabalho mantêm aprovações e pontos de verificação enquanto esperam; veja [execução agendada na área de trabalho](docs/SCHEDULED-DESKTOP.md). O processamento em lote em primeiro plano distingue "ação despachada" de "falha ao observar"; veja [recuperação de falhas da área de trabalho](docs/DESKTOP-FAILURE-RECOVERY.md).

## Star History

<a href="https://star-history.com/#singrain/pupuagent&Date">
  <img src="https://api.star-history.com/svg?repos=singrain/pupuagent&type=Date" alt="Star History Chart">
</a>

## Licença

MIT, veja [LICENSE](LICENSE).
