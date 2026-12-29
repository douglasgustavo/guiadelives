'use strict';

// Markdown básico, montado nó a nó no DOM. Nunca usa innerHTML: qualquer HTML
// digitado aparece como texto, o que protege o token guardado no navegador.

const MD_EM_LINHA = /\\([\\`*_~[\]()#>.!+-])|`([^`]+)`|(!)?\[([^\]]*)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]])|\*\*(\S(?:.*?\S)?)\*\*|(?<!\w)__(\S(?:.*?\S)?)__(?!\w)|~~(\S(?:.*?\S)?)~~|\*(\S(?:.*?\S)?)\*|(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/;

const MD_BLOCO = /^\s*(```|#{1,6}\s|>|[-*+]\s|\d+[.)]\s|([-*_])(\s*\2){2,}\s*$)/;

function mdNo(tag, filhos = [], propriedades = {}) {
  const no = Object.assign(document.createElement(tag), propriedades);
  no.append(...filhos);
  return no;
}

const mdLink = (href, filhos) => mdNo('a', filhos, { href, target: '_blank', rel: 'noopener noreferrer' });

function mdEmLinha(texto) {
  const nos = [];
  let resto = texto;
  let achado;
  while ((achado = MD_EM_LINHA.exec(resto))) {
    const [tudo, escape, codigo, imagem, rotulo, destino, solto, forte1, forte2, riscado, enfase1, enfase2] = achado;
    nos.push(resto.slice(0, achado.index));
    if (escape) nos.push(escape);
    else if (codigo) nos.push(mdNo('code', [codigo]));
    else if (destino && imagem && destino.startsWith('https://')) {
      nos.push(mdNo('img', [], { src: destino, alt: rotulo, loading: 'lazy', referrerPolicy: 'no-referrer' }));
    } else if (destino) nos.push(mdLink(destino, mdEmLinha(rotulo || destino)));
    else if (solto) nos.push(mdLink(solto, [solto]));
    else if (forte1 || forte2) nos.push(mdNo('strong', mdEmLinha(forte1 || forte2)));
    else if (riscado) nos.push(mdNo('del', mdEmLinha(riscado)));
    else nos.push(mdNo('em', mdEmLinha(enfase1 || enfase2)));
    resto = resto.slice(achado.index + tudo.length);
  }
  nos.push(resto);
  return nos;
}

/** Converte o texto em uma lista de elementos. */
function markdown(texto) {
  const linhas = texto.replace(/\r\n?/g, '\n').split('\n');
  const blocos = [];
  let i = 0;

  // Consome as linhas seguidas que começam com o marcador e devolve o conteúdo delas.
  const juntar = (marcador) => {
    const juntas = [];
    while (i < linhas.length && marcador.test(linhas[i])) juntas.push(linhas[i++].replace(marcador, ''));
    return juntas;
  };

  while (i < linhas.length) {
    const linha = linhas[i];
    let achado;
    if (!linha.trim()) {
      i++;
    } else if (/^\s*```/.test(linha)) {
      const codigo = [];
      for (i++; i < linhas.length && !/^\s*```/.test(linhas[i]); i++) codigo.push(linhas[i]);
      i++;
      blocos.push(mdNo('pre', [mdNo('code', [codigo.join('\n')])]));
    } else if ((achado = /^\s*(#{1,6})\s+(.*)$/.exec(linha))) {
      // Os títulos começam em h3 para ficar abaixo dos títulos da página.
      blocos.push(mdNo(`h${Math.min(achado[1].length + 2, 6)}`, mdEmLinha(achado[2])));
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(linha)) {
      blocos.push(mdNo('hr'));
      i++;
    } else if (/^\s*>/.test(linha)) {
      blocos.push(mdNo('blockquote', markdown(juntar(/^\s*> ?/).join('\n'))));
    } else if (/^\s*[-*+]\s+/.test(linha)) {
      blocos.push(mdNo('ul', juntar(/^\s*[-*+]\s+/).map((item) => mdNo('li', mdEmLinha(item)))));
    } else if ((achado = /^\s*(\d+)[.)]\s+/.exec(linha))) {
      const itens = juntar(/^\s*\d+[.)]\s+/).map((item) => mdNo('li', mdEmLinha(item)));
      blocos.push(mdNo('ol', itens, { start: Number(achado[1]) }));
    } else {
      const paragrafo = [];
      do {
        if (paragrafo.length) paragrafo.push(mdNo('br'));
        paragrafo.push(...mdEmLinha(linhas[i++].trim()));
      } while (i < linhas.length && linhas[i].trim() && !MD_BLOCO.test(linhas[i]));
      blocos.push(mdNo('p', paragrafo));
    }
  }
  return blocos;
}
