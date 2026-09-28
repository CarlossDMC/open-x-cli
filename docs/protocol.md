# Protocolo local v2

CLI e MCP conversam com o daemon por WebSocket em `127.0.0.1`. O navegador não participa do protocolo: o daemon controla diretamente um contexto persistente do Playwright.

Cada conexão começa com:

```json
{"kind":"hello","version":2,"role":"client","token":"..."}
```

Comandos usam `client-command`; respostas usam `result`. Ambos carregam o mesmo UUID. Mensagens inválidas encerram a conexão e clientes sem o token interno são rejeitados.

O navegador é serializado pela fila do daemon. Arquivos de mídia são validados localmente e enviados ao campo de upload diretamente pelo Playwright.

Principais códigos de erro: `DAEMON_DOWN`, `BROWSER_NOT_RUNNING`, `NOT_LOGGED_IN`, `SELECTOR_NOT_FOUND`, `MEDIA_REJECTED`, `RATE_LIMITED_LOCAL`, `X_ERROR`, `TIMEOUT`, `INVALID_INPUT` e `DISCORD_ERROR`.

