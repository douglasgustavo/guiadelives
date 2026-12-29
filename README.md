# Guia de Lives

Lista de lives pendentes e concluídas, publicada no GitHub Pages. Qualquer pessoa vê a lista; quem tem a senha pode adicionar, editar, concluir, reabrir e excluir.

Pendentes novas entram no topo, e quem entrou com a senha pode mudar a ordem com **Subir** e **Descer**. Concluídas ficam da mais recente para a mais antiga. No celular, toque em **pendentes** ou **concluídas** no topo para escolher a lista.

A lista se atualiza sozinha: a cada 10 segundos e quando a aba volta a ser exibida. Sem a senha, o GitHub permite só 60 consultas por hora por rede (cerca de 10 minutos nesse ritmo); depois disso, até o limite renovar, a atualização pode atrasar 5 minutos. Com a senha, os 10 segundos se mantêm.

Quando uma versão nova do site é publicada, a página recarrega sozinha em cerca de um minuto (sem interromper quem está preenchendo o formulário). Um arquivo novo do site deve entrar na lista `ARQUIVOS` de `atualizacao.js`.

A descrição de cada live aceita Markdown: títulos, negrito, itálico, riscado, listas, citações, código, linhas divisórias e links. HTML é exibido como texto, e imagens aparecem como link.

## Publicação

1. Envie o código para a branch `main`.
2. Em **Settings → General → Danger Zone**, deixe o repositório **público** (necessário para o GitHub Pages no plano gratuito e para os visitantes lerem a lista).
3. Em **Settings → Pages**, escolha **Deploy from a branch**, branch `main`, pasta `/ (root)`.
4. O site fica em <https://douglasgustavo.github.io/guiadelives/>.

## Primeira configuração (só o dono)

1. Crie um token em <https://github.com/settings/personal-access-tokens/new> (fine-grained):
   - **Repository access:** *Only select repositories* → `guiadelives`
   - **Permissions → Repository → Contents:** *Read and write*
   - Defina uma validade e anote a data.
2. Abra o site, clique em **Entrar**, cole o token e crie a senha (mínimo 12 caracteres).

Isso cria a branch `dados` com `data.json` (a lista) e `config.json` (o token cifrado).

Para trocar a senha, ou quando o token expirar: **Entrar → Trocar senha ou token**.

## Como a senha é protegida

A senha não é gravada em lugar nenhum. O token é cifrado com AES-256-GCM, usando uma chave derivada da senha (PBKDF2-SHA-256, 600.000 iterações). Só a senha correta abre o token.

Limites que vale conhecer:

- O `config.json` é público, então alguém pode tentar adivinhar a senha offline, sem limite de tentativas. Use uma senha longa, como quatro ou cinco palavras aleatórias.
- Quem tem a senha consegue obter o token, e com ele alterar qualquer arquivo deste repositório, inclusive o próprio site. Compartilhe só com pessoas de confiança.
- Trocar a senha **não** invalida o acesso antigo (a versão anterior fica no histórico). Para remover alguém, **revogue o token** no GitHub, gere outro e configure de novo com uma senha nova.
