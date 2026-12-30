'use strict';

// Os dados ficam numa branch separada, para cada salvamento não republicar o site.
const REPO = 'douglasgustavo/guiadelives';
const BRANCH_DADOS = 'dados';
const BRANCH_SITE = 'main';
const ITERACOES = 600000;
const API = `https://api.github.com/repos/${REPO}`;
const CHAVE_SESSAO = 'guiadelives-sessao-2';
const MAXIMO_HISTORICO = 300;
// Atualização automática. Com senha, cada leitura sem novidade responde 304, que não
// conta no limite do GitHub. Sem token, são só 60 consultas por hora.
const INTERVALO = 5000;
const DURACAO_SESSAO = 24 * 60 * 60 * 1000;

const $ = (seletor) => document.querySelector(seletor);
const formItem = $('#form-item');

// { papel: 'editor' | 'visao', token, chave (da lista), leitura (token só de leitura) }
// Fica no localStorage para durar as 24 horas mesmo fechando o navegador.
let sessao = JSON.parse(localStorage.getItem(CHAVE_SESSAO) || sessionStorage.getItem(CHAVE_SESSAO) || 'null');
// Passa para o localStorage um login aberto na versão anterior.
if (sessao) localStorage.setItem(CHAVE_SESSAO, JSON.stringify(sessao));
sessionStorage.removeItem(CHAVE_SESSAO);
let config = null;
let itens = [];
let historico = [];
const abertos = new Set(); // cartões expandidos, para continuarem abertos ao atualizar
const filtro = new Set(); // tags escolhidas (minúsculas); vazio mostra todos os cartões
const cacheLeitura = new Map(); // nome do arquivo -> { etag, chave, valor }
let editando = null;
let ocupado = false;
let versao = 0; // muda a cada salvamento, para descartar leituras antigas
let ultimaConsulta = 0;
let consultando = false;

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

// A lista é cifrada com uma chave aleatória; as senhas só abrem os pacotes que a guardam.

async function cifrarDados(conteudo, chaveLista) {
  const chave = await crypto.subtle.importKey('raw', deBase64(chaveLista), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const dados = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, chave, new TextEncoder().encode(JSON.stringify(conteudo)));
  return { atualizadoEm: conteudo.atualizadoEm, iv: paraBase64(iv), dados: paraBase64(dados) };
}

class ErroChave extends Error {
  constructor() {
    super('A lista agora é protegida. Entre com a senha.');
  }
}

async function abrirDados(conteudo) {
  if (!conteudo?.dados) return conteudo || {};
  if (!sessao?.chave) throw new ErroChave();
  const chave = await crypto.subtle.importKey('raw', deBase64(sessao.chave), 'AES-GCM', false, ['decrypt']);
  const aberto = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deBase64(conteudo.iv) }, chave, deBase64(conteudo.dados));
  return JSON.parse(new TextDecoder().decode(aberto));
}

// ---------- GitHub ----------

class ErroGitHub extends Error {
  constructor(status) {
    super(({
      401: 'O acesso expirou ou foi revogado. Peça ao dono para renovar o token.',
      403: 'O GitHub recusou o acesso (sem permissão ou limite de requisições).',
      404: 'Não encontrado no GitHub. Confira o repositório e as permissões do token.',
    })[status] || `Erro do GitHub (${status}).`);
    this.status = status;
  }
}

async function pedir(caminho, { metodo = 'GET', corpo, chave = sessao?.token, etag } = {}) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (chave) headers.Authorization = `Bearer ${chave}`;
  if (etag) headers['If-None-Match'] = etag;
  const resposta = await fetch(API + caminho, {
    method: metodo, headers, cache: 'no-store', body: corpo && JSON.stringify(corpo),
  });
  if (!resposta.ok && resposta.status !== 304) {
    throw new ErroGitHub(resposta.status);
  }
  return resposta;
}

const github = async (caminho, opcoes) => (await pedir(caminho, opcoes)).json();

/** Lê um JSON da branch de dados. Devolve { conteudo, sha } ou null se não existir. */
async function lerArquivo(nome, chave = sessao?.token) {
  const guardado = cacheLeitura.get(nome);
  const etag = guardado && guardado.chave === chave ? guardado.etag : undefined;
  let resposta;
  try {
    resposta = await pedir(`/contents/${nome}?ref=${BRANCH_DADOS}`, { chave, etag });
  } catch (erro) {
    if (erro.status === 404) return null;
    throw erro;
  }
  if (resposta.status === 304) return guardado.valor;
  const arquivo = await resposta.json();
  const texto = new TextDecoder().decode(deBase64(arquivo.content.replace(/\s/g, '')));
  const valor = { conteudo: JSON.parse(texto), sha: arquivo.sha };
  cacheLeitura.set(nome, { etag: resposta.headers.get('etag'), chave, valor });
  return valor;
}

/** Cópia "raw" do GitHub: não tem limite de consultas, mas pode atrasar até 5 minutos. */
async function lerReserva(nome) {
  const resposta = await fetch(`https://raw.githubusercontent.com/${REPO}/${BRANCH_DADOS}/${nome}`, { cache: 'no-store' });
  if (!resposta.ok) throw new ErroGitHub(resposta.status);
  return resposta.json();
}

/** A configuração é lida antes de haver senha, então sempre sem token. */
async function lerConfig() {
  try {
    return (await lerArquivo('config.json', null))?.conteudo || null;
  } catch (erro) {
    if (![403, 429].includes(erro.status)) throw erro;
    // 404 é o normal quando as senhas ainda não foram criadas.
    return lerReserva('config.json').catch((falha) => {
      if (falha.status === 404) return null;
      throw falha;
    });
  }
}

function gravarArquivo(nome, conteudo, sha, mensagem, chave = sessao?.token) {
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

const CAMPOS = { titulo: 'Título', link: 'Link', sugeridoPor: 'Sugerido por', tags: 'Tags', descricao: 'Descrição' };
const comoTexto = (valor) => (Array.isArray(valor) ? valor.join(', ') : valor || '');
const resumir = (texto) => (texto ? (texto.length > 150 ? `${texto.slice(0, 150)}…` : texto) : '(vazio)');

/** Entrada do histórico para o cartão alterado, ou null se nada mudou. */
function registro(antes, depois, id, acao) {
  const a = antes.find((i) => i.id === id);
  const d = depois.find((i) => i.id === id);
  if (JSON.stringify(a) === JSON.stringify(d)) return null;
  const detalhes = a && d
    ? Object.entries(CAMPOS).filter(([c]) => comoTexto(a[c]) !== comoTexto(d[c]))
      .map(([c, nome]) => `${nome}: ${resumir(comoTexto(a[c]))} → ${resumir(comoTexto(d[c]))}`)
    : [];
  return { quando: new Date().toISOString(), acao, cartao: (d || a).titulo, detalhes };
}

/**
 * Aplica uma alteração sobre a versão mais recente da lista. Se outra pessoa salvou
 * no meio do caminho, o GitHub rejeita o sha antigo e a alteração é refeita.
 */
async function alterar(mudanca, acao, id) {
  if (expirar() || ocupado || sessao?.papel !== 'editor') return false;
  definirOcupado(true);
  avisar('Salvando…');
  try {
    for (let tentativa = 1; ; tentativa++) {
      const atual = await lerArquivo('data.json');
      const antes = await abrirDados(atual?.conteudo);
      const novos = mudanca(antes.itens || []);
      const entrada = registro(antes.itens || [], novos, id, acao);
      const conteudo = {
        itens: novos,
        historico: [...(antes.historico || []), ...(entrada ? [entrada] : [])].slice(-MAXIMO_HISTORICO),
        atualizadoEm: new Date().toISOString(),
      };
      try {
        const gravado = sessao.chave ? await cifrarDados(conteudo, sessao.chave) : conteudo;
        await gravarArquivo('data.json', gravado, atual?.sha, acao);
        mostrar(conteudo);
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
    if (erro instanceof ErroChave) await bloquear(erro.message);
    else avisar(`Não foi possível salvar. ${erro.message}`, true);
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

/** Tags digitadas: sem repetir (ignora maiúsculas), no máximo 10. */
function lerTags(texto) {
  const unicas = new Map();
  for (const parte of texto.split(',')) {
    const tag = parte.trim().slice(0, 30);
    if (tag && !unicas.has(tag.toLowerCase())) unicas.set(tag.toLowerCase(), tag);
  }
  return [...unicas.values()].slice(0, 10);
}

const temTag = (item, tag) => (item.tags || []).some((t) => t.toLowerCase() === tag.toLowerCase());

/** O cartão precisa ter todas as tags escolhidas. */
const passaNoFiltro = (item) => [...filtro].every((tag) => temTag(item, tag));

/** Marca ou desmarca a tag; sem tag, limpa o filtro. */
function filtrarPor(tag) {
  const chave = tag.toLowerCase();
  if (!tag) filtro.clear();
  else if (!filtro.delete(chave)) filtro.add(chave);
  desenhar();
}

function botaoTag(tag, rotulo = tag) {
  return elemento('button', {
    type: 'button', className: 'tag', textContent: rotulo,
    ariaPressed: String(tag ? filtro.has(tag.toLowerCase()) : !filtro.size), onclick: () => filtrarPor(tag),
  });
}

function desenharTags(visiveis) {
  const todas = lerTodasTags(visiveis);
  const barra = $('#filtro-tags');
  const rolagem = barra.scrollLeft; // redesenhar não pode voltar a barra para o começo
  barra.hidden = !todas.length;
  barra.replaceChildren(...(todas.length ? [botaoTag('', 'Todos'), ...todas.map((t) => botaoTag(t))] : []));
  barra.scrollLeft = rolagem;
}

function lerTodasTags(lista) {
  const unicas = new Map();
  for (const tag of lista.flatMap((i) => i.tags || [])) {
    if (!unicas.has(tag.toLowerCase())) unicas.set(tag.toLowerCase(), tag);
  }
  return [...unicas.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

/** Troca dois pendentes de lugar. */
function mover(id, outroId) {
  return alterar((lista) => {
    const ordem = ordenarPendentes(lista).map((i) => i.id);
    const de = ordem.indexOf(id);
    const para = ordem.indexOf(outroId);
    if (de < 0 || para < 0) return lista;
    [ordem[de], ordem[para]] = [ordem[para], ordem[de]];
    return lista.map((i) => (ordem.includes(i.id) ? { ...i, posicao: ordem.length - ordem.indexOf(i.id) } : i));
  }, 'Mudou a ordem', id);
}

function criarItem(item, indice, todos) {
  // Fechado, o cartão mostra só título, sugestão, data de adição e tags.
  const resumo = elemento('span', { className: 'item-meta' });
  if (item.sugeridoPor) resumo.append(elemento('span', { textContent: `Sugerido por: ${item.sugeridoPor}` }));
  if (item.criadoEm) resumo.append(elemento('span', { textContent: `Adicionado em ${formatarDataHora(item.criadoEm)}` }));

  const conteudo = elemento('div', { className: 'item-conteudo', id: `conteudo-${item.id}`, hidden: !abertos.has(item.id) });
  const cabecalho = elemento('button', { type: 'button', className: 'item-cabecalho' },
    elemento('span', { className: 'item-titulo', textContent: item.titulo }), resumo);
  cabecalho.setAttribute('aria-controls', conteudo.id);
  cabecalho.ariaExpanded = String(!conteudo.hidden);

  const meta = elemento('p', { className: 'item-meta' });
  if (linkSeguro(item.link)) {
    meta.append(elemento('a', { href: item.link, target: '_blank', rel: 'noopener noreferrer', textContent: 'Abrir link' }));
  }
  if (item.concluidoEm) meta.append(elemento('span', { textContent: `Concluída em ${formatarData(item.concluidoEm)}` }));
  conteudo.append(meta);
  if (item.descricao) conteudo.append(elemento('div', { className: 'descricao' }, ...markdown(item.descricao)));

  const li = elemento('li', { className: 'item' }, cabecalho);
  if (item.tags?.length) li.append(elemento('div', { className: 'tags' }, ...item.tags.map((t) => botaoTag(t))));
  li.append(conteudo);
  // O toque no cartão abre e fecha; dentro do conteúdo aberto, não.
  li.addEventListener('click', (evento) => {
    if (conteudo.contains(evento.target) || evento.target.closest('.tag')) return;
    conteudo.hidden = !conteudo.hidden;
    cabecalho.ariaExpanded = String(!conteudo.hidden);
    if (conteudo.hidden) abertos.delete(item.id);
    else abertos.add(item.id);
  });
  if (sessao?.papel !== 'editor') return li;

  const concluido = Boolean(item.concluidoEm);
  conteudo.append(elemento('div', { className: 'acoes-form' },
    botaoAcao(concluido ? 'Reabrir' : 'Concluir', item.titulo, () => alterar(
      (lista) => lista.map((i) => (i.id === item.id ? { ...i, concluidoEm: concluido ? null : new Date().toISOString() } : i)),
      concluido ? 'Reabriu' : 'Concluiu', item.id,
    )),
    ...(concluido ? [] : [
      Object.assign(botaoAcao('↑ Subir', item.titulo, () => mover(item.id, todos[indice - 1].id)), { disabled: indice === 0 }),
      Object.assign(botaoAcao('↓ Descer', item.titulo, () => mover(item.id, todos[indice + 1].id)), { disabled: indice === todos.length - 1 }),
    ]),
    botaoAcao('Editar', item.titulo, () => editar(item)),
    botaoAcao('Excluir', item.titulo, () => {
      if (!confirm(`Excluir "${item.titulo}"?`)) return;
      if (editando === item.id) limparFormulario();
      alterar((lista) => lista.filter((i) => i.id !== item.id), 'Excluiu', item.id);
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

function desenharHistorico() {
  $('#lista-historico').replaceChildren(...(historico.length
    ? [...historico].reverse().map((h) => elemento('li', {},
      elemento('strong', { textContent: `${h.acao}: ${h.cartao}` }),
      elemento('span', { textContent: formatarDataHora(h.quando) }),
      ...(h.detalhes || []).map((d) => elemento('p', { textContent: d }))))
    : [elemento('li', { textContent: 'Nenhuma alteração registrada ainda.' })]));
}

function mostrar(conteudo) {
  itens = conteudo.itens || [];
  historico = conteudo.historico || [];
}

// Indica se as senhas já protegem uma lista cifrada (há senha de visualização).
const cifrada = () => config?.v === 2;

function desenhar() {
  // Sem senha nada aparece, mesmo que a configuração lida do cache esteja atrasada.
  const bloqueado = !sessao;
  const editor = sessao?.papel === 'editor';
  $('main').classList.toggle('bloqueado', bloqueado);
  $('#bloqueio').hidden = !bloqueado;
  // Uma tag escolhida pode ter sido removida (ou a página bloqueada).
  for (const tag of [...filtro]) {
    if (bloqueado || !itens.some((i) => temTag(i, tag))) filtro.delete(tag);
  }
  desenharTags(bloqueado ? [] : itens);
  const pendentes = bloqueado ? [] : ordenarPendentes(itens).filter(passaNoFiltro);
  const concluidos = bloqueado ? [] : itens.filter((i) => i.concluidoEm && passaNoFiltro(i))
    .sort((a, b) => b.concluidoEm.localeCompare(a.concluidoEm));
  preencher('#lista-pendentes', '#total-pendentes', pendentes, filtro.size ? 'Nenhuma live pendente com essas tags.' : 'Nenhuma live pendente.');
  preencher('#lista-concluidos', '#total-concluidos', concluidos, filtro.size ? 'Nenhuma live concluída com essas tags.' : 'Nenhuma live concluída ainda.');
  $('#resumo-pendentes').textContent = pendentes.length;
  $('#resumo-concluidos').textContent = concluidos.length;
  formItem.hidden = !editor;
  $('#botao-nova').hidden = !editor || formItem.classList.contains('aberto');
  $('#area-editor').hidden = !editor;
  desenharHistorico();
  $('#botao-acesso').textContent = sessao ? 'Sair' : 'Entrar';
}

/** Só tem efeito visual no celular; em telas largas o formulário fica sempre visível. */
function abrirFormulario(aberto) {
  formItem.classList.toggle('aberto', aberto);
  $('#botao-nova').hidden = sessao?.papel !== 'editor' || aberto;
}

function editar(item) {
  abrirFormulario(true);
  editando = item.id;
  formItem.titulo.value = item.titulo;
  formItem.link.value = item.link || '';
  formItem.descricao.value = item.descricao || '';
  formItem.sugeridoPor.value = item.sugeridoPor || '';
  formItem.tags.value = comoTexto(item.tags);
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

function entrar(nova) {
  sessao = { ...nova, expiraEm: Date.now() + DURACAO_SESSAO };
  localStorage.setItem(CHAVE_SESSAO, JSON.stringify(sessao));
  desenhar();
}

/** Encerra o login com mais de 24 horas. Devolve true se encerrou. */
function expirar() {
  if (!sessao || Date.now() < sessao.expiraEm) return false;
  for (const dialogo of document.querySelectorAll('dialog[open]')) dialogo.close();
  sair();
  avisar('Sua sessão expirou. Entre novamente com a senha.');
  return true;
}

function sair() {
  sessao = null;
  localStorage.removeItem(CHAVE_SESSAO);
  cacheLeitura.clear();
  // Nada do conteúdo fica na página depois de sair.
  abertos.clear();
  mostrar({});
  limparFormulario();
  desenhar();
}

/** Encerra a sessão e volta a consultar a configuração. */
async function bloquear(mensagem) {
  config = await lerConfig().catch(() => config);
  mostrar({});
  sair();
  avisar(mensagem, true);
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

$('#botao-acesso').addEventListener('click', async () => {
  if (sessao) sair();
  else abrirEntrada();
});

function abrirEntrada() {
  abrirDialogo(config ? $('#dialogo-entrar') : $('#dialogo-configurar'));
}

function abrirConfiguracao() {
  abrirDialogo($('#dialogo-configurar'));
  // Com a lista protegida, é preciso uma senha atual para não perder o conteúdo.
  $('#campo-senha-atual').hidden = !cifrada();
  $('#campo-senha-atual input').required = cifrada();
}

$('#botao-bloqueio').addEventListener('click', abrirEntrada);

$('#abrir-configurar').addEventListener('click', () => {
  $('#dialogo-entrar').close();
  abrirConfiguracao();
});

$('#botao-visao').addEventListener('click', () => {
  abrirDialogo($('#dialogo-visao'));
});

$('#botao-principal').addEventListener('click', () => {
  abrirDialogo($('#dialogo-principal'));
});

for (const botao of document.querySelectorAll('[data-fechar]')) {
  botao.addEventListener('click', () => botao.closest('dialog').close());
}

/** Abre um pacote com a senha; devolve null se a senha não for a dele. */
const tentar = (pacote, senha) => decifrar(pacote, senha).catch(() => null);

aoEnviar('#form-entrar', '#erro-entrar', async (form) => {
  // Busca de novo: a senha pode ter sido trocada depois que a página abriu.
  config = (await lerConfig()) || config;
  const senha = form.senha.value;
  let nova = null;
  if (cifrada()) {
    const editor = await tentar(config.editor, senha);
    const visao = editor ? null : await tentar(config.visao, senha);
    if (editor) nova = { papel: 'editor', ...JSON.parse(editor) };
    if (visao) nova = { papel: 'visao', ...JSON.parse(visao) };
  } else {
    const token = await tentar(config, senha);
    if (token) nova = { papel: 'editor', token, chave: null };
  }
  if (!nova) throw new Error('Senha incorreta. Se ela acabou de ser criada ou mudada, aguarde 5 minutos.');
  entrar(nova);
  avisar('');
  await carregarItens();
});

aoEnviar('#form-configurar', '#erro-configurar', async (form) => {
  const senha = form.senha.value;
  const token = form.token.value.trim();
  if (senha !== form.confirmacao.value) throw new Error('As senhas não são iguais.');

  await garantirBranchDados(token);
  const anterior = await lerArquivo('config.json', token);
  let novaConfig;
  let chave = null;
  let leitura;
  if (anterior?.conteudo.v === 2) {
    const atual = form.senhaAtual.value;
    const aberto = (await tentar(anterior.conteudo.editor, atual)) || (await tentar(anterior.conteudo.visao, atual));
    if (!aberto) throw new Error('A senha atual não confere.');
    ({ chave, leitura } = JSON.parse(aberto));
    if (await tentar(anterior.conteudo.visao, senha)) throw new Error('Use uma senha diferente da de visualização.');
    const editor = await cifrar(JSON.stringify({ token, chave, leitura }), senha);
    novaConfig = { v: 2, editor, visao: anterior.conteudo.visao };
  } else {
    novaConfig = await cifrar(token, senha);
  }
  await gravarArquivo('config.json', novaConfig, anterior?.sha, 'Atualiza acesso', token);
  if (!(await lerArquivo('data.json', token))) {
    await gravarArquivo('data.json', { itens: [] }, undefined, 'Cria lista', token);
  }
  config = novaConfig;
  entrar({ papel: 'editor', token, chave, leitura });
  await carregarItens();
});

aoEnviar('#form-principal', '#erro-principal', async (form) => {
  const atual = form.atual.value;
  const senha = form.senha.value;
  if (senha !== form.confirmacao.value) throw new Error('As senhas não são iguais.');

  const anterior = await lerArquivo('config.json');
  const antiga = anterior.conteudo;
  const comVisao = antiga.v === 2;
  const aberto = await tentar(comVisao ? antiga.editor : antiga, atual);
  if (!aberto) throw new Error('Senha principal atual incorreta.');
  if (comVisao && await tentar(antiga.visao, senha)) throw new Error('Use uma senha diferente da de visualização.');

  // O conteúdo guardado no pacote não muda, só a senha que o abre.
  const pacote = await cifrar(aberto, senha);
  const novaConfig = comVisao ? { ...antiga, editor: pacote } : pacote;
  await gravarArquivo('config.json', novaConfig, anterior.sha, 'Muda a senha principal');
  config = novaConfig;
  avisar('Senha principal alterada.');
});

/** Um token de leitura não consegue criar objetos no repositório. */
async function exigirSomenteLeitura(leitura) {
  await lerArquivo('data.json', leitura);
  try {
    await github('/git/blobs', { metodo: 'POST', chave: leitura, corpo: { content: 'teste' } });
  } catch (erro) {
    if ([403, 404].includes(erro.status)) return;
    throw erro;
  }
  throw new Error('Esse token permite escrever. Crie um com Contents: Read-only.');
}

aoEnviar('#form-visao', '#erro-visao', async (form) => {
  const principal = form.principal.value;
  const senha = form.senha.value;
  if (senha !== form.confirmacao.value) throw new Error('As senhas não são iguais.');
  if (senha === principal) throw new Error('A senha de visualização precisa ser diferente da principal.');

  const anterior = await lerArquivo('config.json');
  const atual = anterior.conteudo;
  const aberto = await tentar(atual.v === 2 ? atual.editor : atual, principal);
  if (!aberto) throw new Error('Senha principal incorreta.');
  const dono = atual.v === 2 ? JSON.parse(aberto) : { token: aberto };

  const informado = form.leitura.value.trim();
  const leitura = informado || dono.leitura;
  if (!leitura) throw new Error('Informe o token somente leitura (necessário na primeira vez).');
  if (leitura === dono.token) throw new Error('Use um token diferente do principal.');
  await exigirSomenteLeitura(leitura);

  const chave = dono.chave || paraBase64(crypto.getRandomValues(new Uint8Array(32)));
  const novaConfig = {
    v: 2,
    editor: await cifrar(JSON.stringify({ token: dono.token, chave, leitura }), principal),
    visao: await cifrar(JSON.stringify({ token: leitura, chave }), senha),
  };
  // Primeiro a configuração: assim a chave nunca se perde se o passo seguinte falhar.
  await gravarArquivo('config.json', novaConfig, anterior.sha, 'Define senha de visualização');
  config = novaConfig;
  entrar({ papel: 'editor', token: dono.token, chave, leitura });

  const lista = await lerArquivo('data.json');
  if (lista && !lista.conteudo.dados) {
    const conteudo = { ...lista.conteudo, atualizadoEm: new Date().toISOString() };
    await gravarArquivo('data.json', await cifrarDados(conteudo, chave), lista.sha, 'Protege a lista');
  }
  await carregarItens();
  avisar('Senha de visualização salva. A lista agora só abre com senha.');
});

formItem.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const titulo = formItem.titulo.value.trim();
  const link = formItem.link.value.trim();
  if (!titulo) return avisar('Informe um título.', true);
  if (link && !linkSeguro(link)) return avisar('O link deve começar com http:// ou https://', true);

  const tags = lerTags(formItem.tags.value);
  // Sem tags o campo nem é gravado, para os cartões ficarem como antes.
  const campos = { titulo, link, sugeridoPor: formItem.sugeridoPor.value.trim(), descricao: formItem.descricao.value.trim(), tags: tags.length ? tags : undefined };
  const id = editando;
  const novo = { id: crypto.randomUUID(), ...campos, concluidoEm: null, posicao: Date.now(), criadoEm: new Date().toISOString() };
  const salvou = await alterar(
    (lista) => (id ? lista.map((i) => (i.id === id ? { ...i, ...campos } : i)) : [...lista, novo]),
    id ? 'Editou' : 'Adicionou', id || novo.id,
  );
  if (salvou) {
    limparFormulario();
    // Não esconde o cartão que acabou de ser salvo.
    if (!passaNoFiltro(campos)) filtrarPor('');
  }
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
  if (!sessao) return desenhar();
  const arquivo = await lerArquivo('data.json');
  mostrar(await abrirDados(arquivo?.conteudo));
  marcarSincronia();
  desenhar();
}

const hora = () => new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function marcarSincronia(texto = `Atualizado às ${hora()}`) {
  $('#sincronia').textContent = texto;
}

/** Busca alterações feitas em outros navegadores e redesenha só se algo mudou. */
async function atualizar() {
  // Sem senha não há nada a buscar.
  if (expirar() || !sessao || document.hidden || ocupado || consultando) return;
  consultando = true;
  ultimaConsulta = Date.now();
  const antes = versao;
  try {
    const dados = await abrirDados((await lerArquivo('data.json'))?.conteudo);
    if (ocupado || antes !== versao || !sessao) return;
    const tela = JSON.stringify([itens, historico]);
    mostrar(dados);
    if (JSON.stringify([itens, historico]) !== tela) desenhar();
    marcarSincronia();
  } catch (erro) {
    if (erro instanceof ErroChave || erro.status === 401) await bloquear(erro.message);
    else marcarSincronia(`Falha ao atualizar às ${hora()}; tentando de novo`);
  } finally {
    consultando = false;
  }
}

function agendarAtualizacao() {
  setInterval(atualizar, INTERVALO);
  setInterval(expirar, INTERVALO); // vale mesmo com a aba em segundo plano
  // Ao voltar para a aba ou para o aplicativo, atualiza logo.
  const aoVoltar = () => {
    if (Date.now() - ultimaConsulta >= 5000) atualizar();
  };
  document.addEventListener('visibilitychange', aoVoltar);
  window.addEventListener('focus', aoVoltar);
  window.addEventListener('pageshow', aoVoltar);
  $('#botao-atualizar').addEventListener('click', atualizar);
  // Sair em uma aba encerra também as outras abertas neste navegador.
  window.addEventListener('storage', (evento) => {
    if (evento.key === CHAVE_SESSAO && !evento.newValue && sessao) sair();
  });
}

async function iniciar() {
  ultimaConsulta = Date.now();
  // Logins feitos antes desta regra passam a contar as 24 horas de agora.
  if (sessao && !sessao.expiraEm) entrar(sessao);
  const expirou = expirar();
  desenhar();
  avisar('Carregando…');
  try {
    config = await lerConfig();
    // Sessão aberta antes de a lista ser protegida não tem a chave.
    if (cifrada() && sessao && !sessao.chave) sair();
    await carregarItens();
    if (!expirou) avisar(config ? '' : 'Ainda não configurado. O dono do repositório deve clicar em "Entrar".');
  } catch (erro) {
    if (erro instanceof ErroChave || erro.status === 401) await bloquear(erro.message);
    else avisar(`Não foi possível carregar a lista. ${erro.message}`, true);
  }
}

iniciar().finally(agendarAtualizacao);
