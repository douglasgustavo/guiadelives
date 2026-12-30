# Guia de Lives

Lista de lives pendentes e concluídas, publicada no GitHub Pages. Há duas senhas: a **principal** edita e a de **visualização** só permite ver. Quem tem a principal pode adicionar, editar, concluir, reabrir e excluir.

Os cartões ficam fechados, mostrando título, sugestão, data de adição e tags; toque para ver o conteúdo e os botões.

Cada cartão pode ter **tags** (separadas por vírgula). Toque em uma ou mais tags, no topo ou no cartão, para ver só os cartões que têm todas elas; toque de novo para desmarcar, ou em **Todos** para voltar. A barra de tags rola para os lados.

Pendentes novas entram no topo, e quem entrou com a senha pode mudar a ordem com **Subir** e **Descer**. Concluídas ficam da mais recente para a mais antiga. No celular, toque em **pendentes** ou **concluídas** no topo para escolher a lista.

A lista se atualiza sozinha a cada 5 segundos, só depois do login, e quando a aba volta a ser exibida.

Sem senha, a página não mostra nada. O login dura 24 horas naquele navegador, mesmo fechando-o; em aparelho compartilhado, toque em **Sair**.

Quem entra com a senha principal vê o **Histórico de alterações** (as últimas 300: adições, edições com o antes e o depois, conclusões, exclusões e mudanças de ordem). O histórico não identifica a pessoa.

Quando uma versão nova do site é publicada, a página recarrega sozinha em cerca de um minuto (sem interromper quem está preenchendo o formulário). Um arquivo novo do site deve entrar na lista `ARQUIVOS` de `atualizacao.js`.

A descrição de cada live aceita Markdown: títulos, negrito, itálico, riscado, tabelas, listas, citações, código, linhas divisórias e links. HTML é exibido como texto. Imagens (`![texto](https://...)`) aparecem no cartão, só de endereços `https`; o site que hospeda a imagem vê o IP de quem abre a página.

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

## Mudar senhas

Entre com a senha principal e use a seção **Senhas**, no fim da página. Para a principal, basta a atual e a nova. Mudar a senha não desconecta quem já entrou.

## Senha de visualização

1. Crie um segundo token fine-grained, só para o repositório `guiadelives`, com **Contents: Read-only**.
2. Entre com a senha principal, clique em **Senha de visualização**, informe sua senha principal, o token e a nova senha.

A partir daí a lista é cifrada e a página não mostra nada sem senha. Para trocar a senha de visualização, repita o passo 2 (sem o token). Para cortar o acesso de quem já entrou, revogue o token de leitura, crie outro e informe-o no passo 2; quem já teve a senha ainda conhece a chave da lista e pode decifrar o arquivo público.

O que foi salvo **antes** da proteção continua legível no histórico da branch `dados`.

## Como as senhas são protegidas

A senha não é gravada em lugar nenhum. O token é cifrado com AES-256-GCM, usando uma chave derivada da senha (PBKDF2-SHA-256, 600.000 iterações). Só a senha correta abre o token.

Limites que vale conhecer:

- O `config.json` é público, então alguém pode tentar adivinhar a senha offline, sem limite de tentativas. Use uma senha longa, como quatro ou cinco palavras aleatórias.
- Quem tem a senha consegue obter o token, e com ele alterar qualquer arquivo deste repositório, inclusive o próprio site. Compartilhe só com pessoas de confiança.
- Trocar a senha **não** invalida o acesso antigo (a versão anterior fica no histórico). Para remover alguém, **revogue o token** no GitHub, gere outro e configure de novo com uma senha nova.
