'use strict';

// Os dados ficam numa branch separada, para cada salvamento não republicar o site.
const REPO = 'douglasgustavo/guiadelives';
const BRANCH_DADOS = 'dados';
const BRANCH_SITE = 'main';
const ITERACOES = 600000;
const API = `https://api.github.com/repos/${REPO}`;
const CHAVE_SESSAO = 'guiadelives-token';
// Atualização automática. Sem token, o GitHub permite só 60 consultas por hora;
// esgotado o limite, a página usa a cópia "raw" até ele ser renovado.
const INTERVALO = 10000;

const $ = (seletor) => document.querySelector(seletor);
const formItem = $('#form-item');

let token = sessionStorage.getItem(CHAVE_SESSAO);
let config = null;
let itens = [];
let carimbo = ''; // data do último salvamento presente na tela
let editando = null;
let ocupado = false;
let versao = 0; // muda a cada salvamento, para descartar leituras antigas
let ultimaConsulta = 0;
let consultando = false;
let limiteAte = 0; // até quando o limite sem token está esgotado

// ---------- Criptografia ----------
// A senha não é guardada em lugar nenhum: ela só serve para abrir o token cifrado.

const paraBase64 = (bytes) => {
  let binario = '';
  for (const b of new Uint8Array(bytes)) binario += String.fromCharCode(b);
  return btoa(binario);
};
const deBase64 = (texto) => Uint8Array.from(atob(texto), (c) => c.charCodeAt(0));

async function derivarChave(senha, sal, iteracoes) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: iteracoes },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

async function cifrar(texto, senha) {
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const chave = await derivarChave(senha, sal, ITERACOES);
  const dados = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chave, new TextEncoder().encode(texto));
  return { iteracoes: ITERACOES, sal: paraBase64(sal), iv: paraBase64(iv), dados: paraBase64(dados) };
}

async function decifrar(pacote, senha) {
  const chave = await derivarChave(senha, deBase64(pacote.sal), pacote.iteracoes);
  const texto = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deBase64(pacote.iv) }, chave, deBase64(pacote.dados));
  return new TextDecoder().decode(texto);
}

// ---------- GitHub ----------

class ErroGitHub extends Error {
  constructor(status) {
    super(({
      401: 'O token do GitHub é inválido ou expirou. Use "Trocar senha ou token".',
      403: 'O GitHub recusou o acesso (sem permissão ou limite de requisições).',
      404: 'Não encontrado no GitHub. Confira o repositório e as permissões do token.',
    })[status] || `Erro do GitHub (${status}).`);
    this.status = status;
  }
}

async function github(caminho, { metodo = 'GET', corpo, chave = token } = {}) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (chave) headers.Authorization = `Bearer ${chave}`;
  const resposta = await fetch(API + caminho, {
    method: metodo, headers, cache: 'no-store', body: corpo && JSON.stringify(corpo),
  });
  if (!resposta.ok) {
    if (!chave && [403, 429].includes(resposta.status)) {
      limiteAte = Number(resposta.headers.get('x-ratelimit-reset')) * 1000 || Date.now() + 60000;
    }
    throw new ErroGitHub(resposta.status);
  }
  return resposta.json();
}

/** Lê um JSON da branch de dados. Devolve { conteudo, sha } ou null se não existir. */
async function lerArquivo(nome, chave = token, usarReserva = true) {
  try {
    const arquivo = await github(`/contents/${nome}?ref=${BRANCH_DADOS}`, { chave });
    const texto = new TextDecoder().decode(deBase64(arquivo.content.replace(/\s/g, '')));
    return { conteudo: JSON.parse(texto), sha: arquivo.sha };
  } catch (erro) {
    if (erro.status === 404) return null;
    // Visitantes têm limite de 60 consultas por hora na API; usa o endereço "raw" como reserva.
    if (usarReserva && !chave && erro.status === 403) {
      const resposta = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH_DADOS}/${nome}`, { cache: 'no-store' });
      if (resposta.ok) return { conteudo: await resposta.json() };
    }
    throw erro;
  }
}

function gravarArquivo(nome, conteudo, sha, mensagem, chave = token) {
  const bytes = new TextEncoder().encode(JSON.stringify(conteudo, null, 2));
  return github(`/contents/${nome}`, {
    metodo: 'PUT', chave,
    corpo: { message: mensagem, content: paraBase64(bytes), branch: BRANCH_DADOS, sha },
  });
}

async function garantirBranchDados(chave) {
  try {
    await github(`/git/ref/heads/${BRANCH_DADOS}`, { chave });
  } catch (erro) {
    if (erro.status !== 404) throw erro;
    const origem = await github(`/git/ref/heads/${BRANCH_SITE}`, { chave });
    await github('/git/refs', {
      metodo: 'POST', chave,
      corpo: { ref: `refs/heads/${BRANCH_DADOS}`, sha: origem.object.sha },
    });
  }
}

/**
 * Aplica uma alteração sobre a versão mais recente da lista. Se outra pessoa salvou
 * no meio do caminho, o GitHub rejeita o sha antigo e a alteração é refeita.
 */
async function alterar(mudanca, mensagem) {
  if (ocupado) return false;
  definirOcupado(true);
  avisar('Salvando…');
  try {
    for (let tentativa = 1; ; tentativa++) {
      const atual = await lerArquivo('data.json');
      const novos = mudanca(atual ? atual.conteudo.itens : []);
      try {
        const atualizadoEm = new Date().toISOString();
        await gravarArquivo('data.json', { itens: novos, atualizadoEm }, atual?.sha, mensagem);
        itens = novos;
        carimbo = atualizadoEm;
        marcarSincronia();
        versao++;
        break;
      } catch (erro) {
        if (![409, 422].includes(erro.status) || tentativa === 3) throw erro;
      }
    }
    avisar('');
    return true;
  } catch (erro) {
    avisar(`Não foi possível salvar. ${erro.message}`, true);
    return false;
  } finally {
    definirOcupado(false);
    desenhar();
  }
}

// ---------- Interface ----------

function avisar(texto, falha = false) {
  const aviso = $('#aviso');
  aviso.textContent = texto;
  aviso.hidden = !texto;
  aviso.classList.toggle('falha', falha);
}

function definirOcupado(valor) {
  ocupado = valor;
  for (const botao of document.querySelectorAll('main button')) botao.disabled = valor;
}

function elemento(tag, propriedades = {}, ...filhos) {
  const no = Object.assign(document.createElement(tag), propriedades);
  no.append(...filhos);
  return no;
}

const linkSeguro = (link) => /^https?:\/\//i.test(link || '');
const formatarData = (valor) => new Date(valor).toLocaleDateString('pt-BR');
const formatarDataHora = (valor) => new Date(valor).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

function botaoAcao(texto, titulo, acao, classe = '') {
  return elemento('button', {
    type: 'button', className: `botao secundario ${classe}`, textContent: texto,
    ariaLabel: `${texto}: ${titulo}`, onclick: acao,
  });
}

/** Pendentes na ordem escolhida; itens novos entram no topo. */
function ordenarPendentes(lista) {
  // Itens antigos não têm "posicao": a ordem em que foram salvos indica quais são mais recentes.
  return lista.map((item, indice) => ({ item, peso: item.posicao ?? indice }))
    .filter(({ item }) => !item.concluidoEm)
    .sort((a, b) => b.peso - a.peso)
    .map(({ item }) => item);
}

/** Troca um pendente de lugar com o vizinho (-1 sobe, 1 desce). */
function mover(id, passo) {
  return alterar((lista) => {
    const ordem = ordenarPendentes(lista).map((i) => i.id);
    const de = ordem.indexOf(id);
    const para = de + passo;
    if (de < 0 || para < 0 || para >= ordem.length) return lista;
    [ordem[de], ordem[para]] = [ordem[para], ordem[de]];
    return lista.map((i) => (ordem.includes(i.id) ? { ...i, posicao: ordem.length - ordem.indexOf(i.id) } : i));
  }, 'Muda a ordem');
}

function criarItem(item, indice, todos) {
  const meta = elemento('p', { className: 'item-meta' });
  if (item.sugeridoPor) meta.append(elemento('span', { textContent: `Sugerido por: ${item.sugeridoPor}` }));
  if (item.criadoEm) meta.append(elemento('span', { textContent: `Adicionado em ${formatarDataHora(item.criadoEm)}` }));
  if (linkSeguro(item.link)) {
    meta.append(elemento('a', { href: item.link, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir link' }));
  }
  if (item.concluidoEm) meta.append(elemento('span', { textContent: `Concluída em ${formatarData(item.concluidoEm)}` }));

  const li = elemento('li', { className: 'item' }, elemento('p', { className: 'item-titulo', textContent: item.titulo }), meta);
  if (item.descricao) li.append(elemento('div', { className: 'descricao' }, ...markdown(item.descricao)));
  if (!token) return li;

  const concluido = Boolean(item.concluidoEm);
  li.append(elemento('div', { className: 'acoes-form' },
    botaoAcao(concluido ? 'Reabrir' : 'Concluir', item.titulo, () => alterar(
      (lista) => lista.map((i) => (i.id === item.id ? { ...i, concluidoEm: concluido ? null : new Date().toISOString() } : i)),
      concluido ? 'Reabre item' : 'Conclui item',
    )),
    ...(concluido ? [] : [
      Object.assign(botaoAcao('↑ Subir', item.titulo, () => mover(item.id, -1)), { disabled: indice === 0 }),
      Object.assign(botaoAcao('↓ Descer', item.titulo, () => mover(item.id, 1)), { disabled: indice === todos.length - 1 }),
    ]),
    botaoAcao('Editar', item.titulo, () => editar(item)),
    botaoAcao('Excluir', item.titulo, () => {
      if (!confirm(`Excluir "${item.titulo}"?`)) return;
      if (editando === item.id) limparFormulario();
      alterar((lista) => lista.filter((i) => i.id !== item.id), 'Exclui item');
    }, 'perigo'),
  ));
  return li;
}

function preencher(lista, contador, dados, textoVazio) {
  $(contador).textContent = dados.length;
  $(lista).replaceChildren(...(dados.length
    ? dados.map(criarItem)
    : [elemento('li', { className: 'vazio', textContent: textoVazio })]));
}

function desenhar() {
  const pendentes = ordenarPendentes(itens);
  const concluidos = itens.filter((i) => i.concluidoEm)
    .sort((a, b) => b.concluidoEm.localeCompare(a.concluidoEm));
  preencher('#lista-pendentes', '#total-pendentes', pendentes, 'Nenhuma live pendente.');
  preencher('#lista-concluidos', '#total-concluidos', concluidos, 'Nenhuma live concluída ainda.');
  $('#resumo-pendentes').textContent = pendentes.length;
  $('#resumo-concluidos').textContent = concluidos.length;
  formItem.hidden = !token;
  $('#botao-nova').hidden = !token || formItem.classList.contains('aberto');
  $('#botao-acesso').textContent = token ? 'Sair' : 'Entrar';
}

/** Só tem efeito visual no celular; em telas largas o formulário fica sempre visível. */
function abrirFormulario(aberto) {
  formItem.classList.toggle('aberto', aberto);
  $('#botao-nova').hidden = !token || aberto;
}

function editar(item) {
  abrirFormulario(true);
  editando = item.id;
  formItem.titulo.value = item.titulo;
  formItem.link.value = item.link || '';
  formItem.descricao.value = item.descricao || '';
  formItem.sugeridoPor.value = item.sugeridoPor || '';
  $('#titulo-form').textContent = 'Editar live';
  $('#botao-salvar').textContent = 'Salvar alterações';
  $('#botao-cancelar').hidden = false;
  formItem.titulo.focus();
}

function limparFormulario() {
  editando = null;
  formItem.reset();
  $('#titulo-form').textContent = 'Nova live';
  $('#botao-salvar').textContent = 'Adicionar';
  $('#botao-cancelar').hidden = true;
  abrirFormulario(false);
}

function entrar(novoToken) {
  token = novoToken;
  sessionStorage.setItem(CHAVE_SESSAO, token);
  desenhar();
}

function sair() {
  token = null;
  sessionStorage.removeItem(CHAVE_SESSAO);
  limparFormulario();
  desenhar();
}

function abrirDialogo(dialogo) {
  dialogo.querySelector('form').reset();
  dialogo.querySelector('.erro').textContent = '';
  dialogo.showModal();
}

/** Envia o formulário de um diálogo, mostrando erros dentro dele. */
function aoEnviar(seletor, seletorErro, acao) {
  $(seletor).addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const form = evento.target;
    const botao = form.querySelector('[type="submit"]');
    const erro = $(seletorErro);
    botao.disabled = true;
    erro.textContent = '';
    try {
      await acao(form);
      form.reset();
      form.closest('dialog').close();
    } catch (falha) {
      erro.textContent = falha.message;
    } finally {
      botao.disabled = false;
    }
  });
}

$('#botao-acesso').addEventListener('click', () => {
  if (token) sair();
  else abrirDialogo(config ? $('#dialogo-entrar') : $('#dialogo-configurar'));
});

$('#abrir-configurar').addEventListener('click', () => {
  $('#dialogo-entrar').close();
  abrirDialogo($('#dialogo-configurar'));
});

for (const botao of document.querySelectorAll('[data-fechar]')) {
  botao.addEventListener('click', () => botao.closest('dialog').close());
}

aoEnviar('#form-entrar', '#erro-entrar', async (form) => {
  // Busca de novo: a senha pode ter sido trocada depois que a página abriu.
  config = (await lerArquivo('config.json', null))?.conteudo || config;
  let aberto;
  try {
    aberto = await decifrar(config, form.senha.value);
  } catch {
    throw new Error('Senha incorreta.');
  }
  entrar(aberto);
  await carregarItens();
});

aoEnviar('#form-configurar', '#erro-configurar', async (form) => {
  const senha = form.senha.value;
  const chave = form.token.value.trim();
  if (senha !== form.confirmacao.value) throw new Error('As senhas não são iguais.');

  await garantirBranchDados(chave);
  const pacote = await cifrar(chave, senha);
  const anterior = await lerArquivo('config.json', chave);
  await gravarArquivo('config.json', pacote, anterior?.sha, 'Atualiza acesso', chave);
  if (!(await lerArquivo('data.json', chave))) {
    await gravarArquivo('data.json', { itens: [] }, undefined, 'Cria lista', chave);
  }
  config = pacote;
  entrar(chave);
  await carregarItens();
});

formItem.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const titulo = formItem.titulo.value.trim();
  const link = formItem.link.value.trim();
  if (!titulo) return avisar('Informe um título.', true);
  if (link && !linkSeguro(link)) return avisar('O link deve começar com http:// ou https://', true);

  const campos = { titulo, link, sugeridoPor: formItem.sugeridoPor.value.trim(), descricao: formItem.descricao.value.trim() };
  const id = editando;
  const novo = { id: crypto.randomUUID(), ...campos, concluidoEm: null, posicao: Date.now(), criadoEm: new Date().toISOString() };
  const salvou = await alterar(
    (lista) => (id ? lista.map((i) => (i.id === id ? { ...i, ...campos } : i)) : [...lista, novo]),
    id ? 'Edita item' : 'Adiciona item',
  );
  if (salvou) limparFormulario();
});

$('#botao-cancelar').addEventListener('click', limparFormulario);
$('#botao-nova').addEventListener('click', () => {
  abrirFormulario(true);
  $('#botao-cancelar').hidden = false;
  formItem.titulo.focus();
});

// No celular, o indicador tocado escolhe qual lista aparece.
for (const indicador of document.querySelectorAll('[data-lista]')) {
  indicador.addEventListener('click', () => {
    $('.colunas').dataset.mostrar = indicador.dataset.lista;
    for (const outro of document.querySelectorAll('[data-lista]')) outro.ariaPressed = String(outro === indicador);
  });
}

async function carregarItens() {
  const arquivo = await lerArquivo('data.json');
  itens = arquivo?.conteudo.itens || [];
  carimbo = arquivo?.conteudo.atualizadoEm || '';
  marcarSincronia();
  desenhar();
}

const hora = () => new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function marcarSincronia(texto = `Atualizado às ${hora()}`) {
  $('#sincronia').textContent = texto;
}

/** Cópia "raw" do GitHub: não tem limite de consultas, mas pode atrasar até 5 minutos. */
async function lerReserva() {
  const resposta = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH_DADOS}/data.json`, { cache: 'no-store' });
  if (!resposta.ok) throw new ErroGitHub(resposta.status);
  return resposta.json();
}

/** Busca alterações feitas em outros navegadores e redesenha só se algo mudou. */
async function atualizar() {
  if (document.hidden || ocupado || consultando) return;
  consultando = true;
  ultimaConsulta = Date.now();
  const antes = versao;
  try {
    // Uma falha aqui não pode impedir a atualização da lista.
    if (!config) config = (await lerArquivo('config.json', token, false).catch(() => null))?.conteudo || null;
    let dados;
    let atrasada = false;
    // Com o limite esgotado, nem adianta chamar a API.
    if (!token && Date.now() < limiteAte) {
      atrasada = true;
    } else {
      try {
        dados = (await lerArquivo('data.json', token, false))?.conteudo;
      } catch (erro) {
        if (token || ![403, 429].includes(erro.status)) throw erro;
        atrasada = true;
      }
    }
    if (atrasada) dados = await lerReserva();
    if (ocupado || antes !== versao) return;
    // A reserva só vale se for mais nova, para nunca desfazer o que já está na tela.
    const serve = !atrasada || (dados?.atualizadoEm || '') > carimbo;
    const novos = dados?.itens || [];
    if (serve) {
      carimbo = dados?.atualizadoEm || carimbo;
      if (JSON.stringify(novos) !== JSON.stringify(itens)) {
        itens = novos;
        desenhar();
      }
    }
    marcarSincronia(atrasada ? `Conferido às ${hora()}. Limite do GitHub: pode atrasar 5 min. Entre com a senha para atualizar em 10 s.` : undefined);
    if (config) avisar('');
  } catch (erro) {
    if (erro.status === 401) {
      sair();
      avisar(erro.message, true);
    }
    marcarSincronia(`Falha ao atualizar às ${hora()}; tentando de novo`);
  } finally {
    consultando = false;
  }
}

function agendarAtualizacao() {
  setInterval(atualizar, INTERVALO);
  // Ao voltar para a aba ou para o aplicativo, atualiza logo.
  const aoVoltar = () => {
    if (Date.now() - ultimaConsulta >= 5000) atualizar();
  };
  document.addEventListener('visibilitychange', aoVoltar);
  window.addEventListener('focus', aoVoltar);
  window.addEventListener('pageshow', aoVoltar);
  $('#botao-atualizar').addEventListener('click', atualizar);
}

async function iniciar() {
  ultimaConsulta = Date.now();
  desenhar();
  avisar('Carregando…');
  try {
    config = (await lerArquivo('config.json', null))?.conteudo || null;
    await carregarItens();
    avisar(config ? '' : 'Ainda não configurado. O dono do repositório deve clicar em "Entrar".');
  } catch (erro) {
    if (erro.status === 401) sair();
    avisar(`Não foi possível carregar a lista. ${erro.message}`, true);
  }
}

iniciar().finally(agendarAtualizacao);
