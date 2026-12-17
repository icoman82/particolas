# PARTICOLAS

App local (roda no navegador, sem internet) para separar modelos 3D coloridos em peças imprimíveis e adicionar conectores.

## Como abrir
Dê dois cliques em **Abrir Partes3D.command** (ou rode `node serve.mjs` nesta pasta). Ele abre `http://127.0.0.1:5178`.

- `index.html`: a landing page (abertura em partículas, Diabinho 3D que se desmonta com o mouse).
- `app.html`: a ferramenta. `app.html?tour=1` abre o **tour guiado** (pop-up ao lado de cada ferramenta, com “Fazer por mim”); `app.html?demo=1` já carrega o boneco de exemplo. O botão **Tour** no topo do app reinicia o tour.
- `brand/`: logo em SVG, tema “Bancada”, folha de marca e a animação de partículas.
- `docs/pesquisa-usuarios.md`: proto-personas e roteiro de entrevistas.

## Fluxo
0. Ao abrir, o app **checa e repara** a malha (faces duplicadas, arestas não-manifold, normais invertidas, buracos) e sugere **simplificar** malhas pesadas — a simplificação preserva as bordas entre cores.
1. **Abrir** um `.glb` (cor de material, de vértice ou textura) ou `.3mf` (cores, pintura multicor do Bambu/Orca/Prusa, filamento por objeto).
2. **Cores**: reagrupar em N cores, juntar cores, mudar cor, pincel, conta-gotas, 🩹 corretor de manchas (clique e a mancha vira a cor ao redor), ✨ bordas suaves (refina e suaviza a transição entre cores) e **preencher por**: ✨ inteligente (geometria + cor), região da mesma cor, geometria (até a quina), cor parecida, ou tudo acima/abaixo de uma altura; suavizar contorno, limpar ilhas, refinar malha (contorno mais fino em modelos com textura). ★ marca a cor base (corpo).
3. **Separar**: “Analisar cores” sugere quais cores dá para separar (✂ em cada cor liga/desliga); por cor (incrustação com profundidade escolhida, opcionalmente com folga) ou por objeto do arquivo.
4. **Peças**: 🩺 inspetor (fragmentos, corpos soltos, peças finas demais, maior que a mesa) com correção em um clique; renomear, ocultar, unir, separar ilhas, explodir a vista.
4b. **Base na mesa**: base plana automática (acha o menor corte que dá apoio firme) ou em mm, e “deitar pela face” (clique na face que deve ficar na mesa).
5. **Corte**: plano X/Y/Z, pela face clicada, com inclinação; conectores automáticos e **interlock** (chave no contorno do corte, com altura, parede e taper em graus).
6. **Conectores**: pino fixo, pino solto, encaixe bulb (com fenda), rosca macho/fêmea (hélice real), bolso de ímã, **junta de bola de action figure** (soquete com lábio e fendas que seguram a pose), **Bobble Head** (mola impressa, mola comprada ou pivô — a cabeça flutua acima do corpo e balança). Clique na face.
7. **Tolerâncias**: calculadas pela impressora (bico/resina), material e ajuste.
8. **Exportar**: 3MF multicor (um objeto por peça, com cor) ou ZIP de STLs.

Atalhos: `⌘Z` desfazer · `⌘⇧Z` refazer · `Esc` sai da ferramenta · `F` enquadra.

Requisito: Node.js (só para o servidor local). Bibliotecas incluídas em `vendor/`: three.js, Manifold (booleanas), fflate.
