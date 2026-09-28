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
      "args": ["--disable-extensions"]
    }
  }
}
```

Perfis contraditórios (idioma principal diferente do `locale`, viewport maior que a tela, `platform` de outro sistema que o User-Agent, `args` como `--lang` ou `--user-agent` que duplicam campos do perfil) são rejeitados antes de abrir o navegador. Os valores de `webgl` são apenas esperados: o diagnóstico os compara, mas nada é injetado nas páginas.

```bash
x browser diagnose            # relatório JSON; código de saída 1 se houver contradição com o perfil
x browser diagnose --headed
```

O diagnóstico abre um perfil temporário, carrega a página local `packages/browser/fixtures/diagnostics.html` servida em `127.0.0.1` e compara `navigator.*`, cabeçalhos HTTP, tela, fuso horário, WebGL, permissões e workers com o perfil. Em `inconsistencies`, `error` indica um valor que contradiz o perfil configurado e `warning` indica valores expostos que se contradizem entre si.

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
