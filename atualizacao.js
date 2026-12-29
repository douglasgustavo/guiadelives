'use strict';

// Recarrega a página quando uma versão nova é publicada no GitHub Pages.
// Compara o conteúdo dos próprios arquivos, então não há número de versão para atualizar.

(() => {
  const ARQUIVOS = ['./', 'styles.css', 'app.js', 'markdown.js', 'atualizacao.js'];
  const CHAVE_RECARGA = 'guiadelives-versao';

  /** Devolve o conteúdo de todos os arquivos, ou null se algum falhar. */
  async function ler(cache) {
    try {
      const textos = await Promise.all(ARQUIVOS.map(async (arquivo) => {
        const resposta = await fetch(arquivo, { cache });
        if (!resposta.ok) throw new Error(String(resposta.status));
        return resposta.text();
      }));
      return JSON.stringify(textos);
    } catch {
      return null;
    }
  }

  // Não recarrega enquanto há algo que se perderia.
  const emUso = () => ocupado || editando !== null || document.querySelector('dialog[open]') !== null
    || ['titulo', 'link', 'sugeridoPor', 'tags', 'descricao'].some((nome) => formItem[nome].value !== '');

  async function resumir(texto) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
    return new Uint8Array(bytes).join('.');
  }

  // "force-cache" lê a cópia que o navegador usou para montar esta página.
  const inicial = ler('force-cache');
  let verificando = false;

  async function verificar() {
    if (document.hidden || verificando) return;
    verificando = true;
    try {
      const antes = await inicial;
      // "no-cache" confere com o servidor e já deixa os arquivos novos no cache para a recarga.
      const agora = await ler('no-cache');
      if (!antes || !agora || antes === agora || emUso()) return;
      // Recarrega no máximo uma vez por versão, para nunca ficar em ciclo.
      const marca = await resumir(agora);
      if (sessionStorage.getItem(CHAVE_RECARGA) === marca) return;
      sessionStorage.setItem(CHAVE_RECARGA, marca);
      location.reload();
    } finally {
      verificando = false;
    }
  }

  setInterval(verificar, 60000);
  document.addEventListener('visibilitychange', verificar);
})();
