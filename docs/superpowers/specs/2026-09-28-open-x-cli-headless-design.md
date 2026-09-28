# Design headless do open-x-cli

O CLI e o servidor MCP enviam comandos autenticados ao daemon local. O daemon mantém um único contexto persistente do Playwright, serializa operações, aplica limites locais e controla diretamente o X.

```text
CLI / MCP -> WebSocket localhost -> daemon -> Playwright -> Chromium headless -> x.com
                                      |
                                      +-> Discord webhook
```

O login é feito uma vez com `x browser login` em modo visível. Cookies e storage ficam em `~/.config/open-x/browser-profile`; o daemon reabre o mesmo perfil em modo headless. Leituras capturam as respostas GraphQL geradas pela navegação do site. Escritas usam locators, validam exatamente o conteúdo do composer e só consideram sucesso após uma resposta `CreateTweet` com ID.

Posts, replies, leituras e polling passam por uma fila serial. Operações interativas têm prioridade sobre o watcher. O daemon não expõe cookies e aceita conexões somente em loopback com token interno.

