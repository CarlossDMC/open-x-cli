# Smoke test

1. Rode `x browser install`.
2. Rode `x browser login`, autentique no X e espere a janela fechar.
3. Rode `./start.sh` e confirme `Browser: running`, `Mode: headless` e `X login: logged in`.
4. Rode `x timeline --count 5` e confira que o processo termina.
5. Rode `x post "teste local" --dry-run` e confirme que nada foi publicado.
6. Rode `x notifications --count 5`.
7. Rode `x discord test` e confirme a mensagem no canal.
8. Reinicie com `./start.sh restart` e confirme que o login persistiu.

Antes de testar uma publicação real, use um texto único e confirme o resultado retornado pelo `CreateTweet`.

