# open-x-cli

CLI local para automatizar uma conta do X com Playwright e um perfil persistente do Chromium. O daemon roda o navegador em modo headless; uma janela só é aberta durante o login inicial.

## Requisitos

- Node.js 20+
- pnpm 9+
- Linux ou WSL com suporte a aplicações gráficas para o login inicial

## Instalação e primeiro login

```bash
pnpm install
pnpm build
node packages/cli/dist/bin.js browser install
node packages/cli/dist/bin.js browser login
./start.sh
```

O login fica salvo em `~/.config/open-x/browser-profile`. Depois disso, não é necessário manter uma página ou janela aberta.

Se o comando `x` estiver disponível no `PATH`, os equivalentes são:

```bash
x browser install
x browser login
x daemon start
```

Também é possível importar cookies exportados sem colocá-los no histórico do shell:

```bash
x browser import-cookies --stdin < cookies.json
```

O arquivo deve ser apagado depois da importação e tratado como uma credencial da conta.

## Uso

```bash
x status
x timeline --count 5
x notifications --count 20
x post "texto"
x post "texto" --dry-run
x reply <tweet-id-ou-url> "resposta"
x notify "mensagem para o Discord"
```

O `--dry-run` preenche e confere o composer, limpa o texto e não publica.

## Personalidade e Discord

```bash
x personality set --file personalidade.md
x personality show
x discord configure --stdin
x discord test
```

O prompt configurado é exposto ao MCP como instrução e pelo prompt `x_personality`. O webhook e o token interno ficam redigidos em saídas de configuração.

## Perfil do navegador

Todas as inicializações do Chromium (daemon, `browser login`, `browser import-cookies` e o diagnóstico) usam o mesmo perfil, definido em `browser.profile` no `config.json`. Os campos são opcionais e substituem os padrões (`pt-BR`, `America/Sao_Paulo`, viewport 1365x900, tela 1920x1080):

```json
{
  "browser": {
    "profile": {
      "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
      "platform": "Win32",
      "locale": "en-GB",
      "languages": ["en-GB", "en"],
      "timezoneId": "Europe/London",
      "viewport": { "width": 1280, "height": 720 },
      "screen": { "width": 1600, "height": 900 },
      "deviceScaleFactor": 2,
      "webgl": { "vendor": "Google Inc. (Google)" },
      "permissions": ["geolocation"],
      "args": ["--disable-extensions"],
      "headlessMode": "new"
    }
  }
}
```

Perfis contraditórios (idioma principal diferente do `locale`, viewport maior que a tela, `platform` de outro sistema que o User-Agent, `args` como `--lang` ou `--user-agent` que duplicam campos do perfil) são rejeitados antes de abrir o navegador. Os valores de `webgl` são apenas esperados: o diagnóstico os compara, mas nada é injetado nas páginas.

Headed e headless recebem exatamente as mesmas opções de inicialização; só a flag `headless` muda:

- `headlessMode: "new"` (padrão) usa o binário completo do Chromium (canal `chromium` do Playwright) também no headless, com o mesmo visualizador de PDF, plugins e marcas de Client Hints do headed. `"shell"` usa o `chromium-headless-shell`, mais leve.
- Sem `userAgent` configurado, o User-Agent que o Chromium headed reporta (sem `HeadlessChrome`, versão reduzida `MAJOR.0.0.0`) é lido de uma instância headless curta e aplicado pela opção `userAgent` do Playwright nos dois modos. Com isso, o Playwright deriva o `navigator.userAgentData`, os cabeçalhos `Sec-CH-UA*` e os valores dos workers do mesmo UA.

```bash
x browser diagnose                   # headless e headed, com comparação entre os dois
x browser diagnose --mode headless   # só um modo
```

O diagnóstico abre um perfil temporário, carrega a página local `packages/browser/fixtures/diagnostics.html` servida em `127.0.0.1` e compara `navigator.*`, `navigator.userAgentData` (incluindo valores de alta entropia), cabeçalhos HTTP (`User-Agent`, `Accept-Language`, `Sec-CH-UA*`), tela, fuso horário, WebGL, permissões e workers com o perfil. Em `modes.<modo>.inconsistencies`, `error` indica um valor que contradiz o perfil configurado e `warning` indica valores expostos que se contradizem entre si. `comparison.differences` lista apenas os campos que ainda diferem entre headed e headless; `inherent: true` marca as diferenças que não têm API suportada para remover. O código de saída é 1 se algum modo contradiz o perfil ou se sobra uma diferença não explicada. Sem `DISPLAY`/`WAYLAND_DISPLAY` no Linux, o modo headed é pulado e o motivo aparece em `comparison.skippedReason`.

Limitações que o diagnóstico continua reportando, em vez de mascarar:

- `window.outerWidth/outerHeight`: o headed inclui moldura e barra do navegador; o headless não tem interface. Não há API para emular o tamanho externo.
- `navigator.platform` configurado é aplicado por página via `Emulation.setUserAgentOverride`; workers continuam com a plataforma nativa (`worker.platform`).
- WebGL reflete a GPU que o Chromium obtém em cada modo e máquina; os valores de `webgl` do perfil são só comparados.
- `navigator.webdriver` é `true` nos dois modos e é apenas reportado.
- Com `headlessMode: "shell"`, as marcas `HeadlessChrome` do `userAgentData`/`Sec-CH-UA` e a ausência do visualizador de PDF não podem ser alteradas por API suportada; o diagnóstico as aponta como diferenças não explicadas.

## Agente de presença social

`packages/agent` roda um ciclo com dois fluxos, a partir de uma única coleta:

```
fontes (trends, timeline, watchlist, menções, tópicos, conversas com autores conhecidos)
  → collectors (leituras pelo daemon, sem IA)
  → uma classificação por IA por ciclo para os dois fluxos (claude -p sem tools, Sonnet; recebe o conteúdo já coletado)
  → scoring em código (pesos e thresholds de config.agent.scoring)
  ├─ posts:   relevância → ângulo próprio → draft + qualidade → validação → duplicidade → fila editorial → publicação quando a cadência permite
  └─ replies: relevância, valor, conversa (IA) + frescor, relação (código) → score final → até 3 sugestões → fila de aprovação
```

Posts não nascem de tendência: cada item para no primeiro critério que falhar (`trend skipped: relevance too low`, `post skipped: no original angle`, `duplicate of a recent post`), e um ciclo sem nada bom não publica nada. Replies **nunca** são publicados sozinhos; só `x replies send` publica.

```bash
x agent run [--posts|--replies] [--dry-run]   # um ciclo; o agendador chama isso
x agent log                                    # decisões recentes com motivo curto
x agent authors                                # memória de autores
x agent usage                                  # tokens e custo estimado por dia e por etapa
x posts list | publish <id> | skip <id>        # fila editorial
x replies list                                 # oportunidades pendentes por score
x replies show <post-id>                       # texto, motivo, scores e sugestões
x replies send <post-id> [--suggestion N | --text "..."] [--dry-run]
x replies skip <post-id> | regenerate <post-id>
```

Configuração em `config.json`, seção `agent`: `handle`, `topics`, `searchTerms`, `watchlist`, `model` (escrita: drafts e sugestões; vazio usa o padrão do Claude Code), `classifyModel` (classificação, padrão `claude-sonnet-5-5`), `posts` (`autoPublish`, `minIntervalMinutes`, `maxPerDay`, `candidateTtlHours`), `replies` (`maxOpportunitiesPerRun`, `maxAgeHours`, `minLikes`) e `scoring`:

- `scoring.post`: `weights` (relevance 0.4, originality 0.35, quality 0.25), `duplicationPenalty`, `duplicateSimilarity`, `minRelevance`, `minOriginality`, `minScore`;
- `scoring.reply`: `weights` (relevance 0.35, value 0.3, conversation 0.2, freshness 0.15), `minRelevance`, `minValue`, `minScore`, `freshnessHalfLifeHours`, `relationshipBoost`.

Os pesos de cada fluxo precisam somar 1. Tudo fica em `~/.config/open-x/agent/`: `posts.json`, `replies.json`, `authors.json`, `seen.json` (posts já avaliados, para não pagar a IA duas vezes) e `decisions.jsonl`. As decisões também saem no stderr, e filas novas e oportunidades de reply vão para o Discord.

`scripts/autopost/autopost.mjs` roda `x agent run` e é o que o timer (`scripts/autopost/install.sh`) e o agendador do Docker executam; `--dry-run` / `AUTOPOST_DRY_RUN=1` pontuam e enfileiram sem publicar.

## Docker / VPS

A imagem (`Dockerfile`, baseada em `mcr.microsoft.com/playwright:v1.63.0-noble`) traz o Chromium do Playwright, o projeto compilado e o Claude Code. O `docker-compose.yml` sobe dois serviços com a mesma imagem:

- `daemon`: o daemon com o Chromium headless;
- `autopost`: o agendador (`scripts/autopost/scheduler.mjs`), que roda o `autopost.mjs` nas horas de `AUTOPOST_HOURS` (padrão `8-22/2`: a cada 2 h, das 8h às 22h). Ele fala com o daemon pela rede interna do compose (`OPEN_X_DAEMON_HOST=daemon`); o daemon escuta nessa rede (`OPEN_X_BIND_HOST=0.0.0.0`), nenhuma porta é publicada no host e toda conexão exige o token interno.

Configuração, perfil do navegador (login do X) e logs ficam em `./data`, montado em `/home/pwuser/.config/open-x`.

Na VPS:

```bash
git clone https://github.com/CarlossDMC/open-x-cli.git && cd open-x-cli
# da sua máquina, com o daemon local parado (./start.sh stop):
#   rsync -a --exclude 'browser-profile/Singleton*' --exclude daemon.pid ~/.config/open-x/ vps:open-x-cli/data/
sudo chown -R 1001:1001 data          # uid do usuário pwuser no container
cp .env.example .env                  # coloque o token de `claude setup-token`
docker compose up -d --build
docker compose exec daemon x status
docker compose exec daemon x browser diagnose --mode headless
docker compose logs -f autopost
docker compose exec autopost tail -n 20 /home/pwuser/.config/open-x/autopost.jsonl
```

O `.env.example` começa com `AUTOPOST_DRY_RUN=1`: o agendador gera e registra os posts sem publicar. Quando os textos estiverem bons, troque para `0` e rode `docker compose up -d autopost`. O login do X não é feito dentro do container (não há janela); o perfil vem da sua máquina ou de `docker compose stop daemon && docker compose run --rm -T --no-deps daemon x browser import-cookies --stdin < cookies.json`. O X pode pedir verificação ao ver a sessão vindo do IP da VPS.

## Operação

```bash
./start.sh                 # compila, valida e inicia
./start.sh --no-build      # inicia sem recompilar
./start.sh status
./start.sh restart
./start.sh stop
```

Arquivos locais:

- configuração: `~/.config/open-x/config.json`
- perfil do navegador: `~/.config/open-x/browser-profile`
- log do daemon: `~/.config/open-x/daemon.log`
- estado do watcher: `~/.config/open-x/state.json`

O WebSocket do daemon escuta apenas em `127.0.0.1` e exige um token interno gerado automaticamente. A configuração e o perfil são criados com permissões restritas ao usuário.

## Desenvolvimento

```bash
pnpm build
pnpm typecheck
pnpm test
pnpm test:integration
pnpm lint
```
