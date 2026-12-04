/* =========================================================================
   Conta Blocos — ETAPA 2: lógica do jogo (port do main.py)
   - time.sleep vira await; o loop principal é uma máquina de estados igual
     à do ESP32.
   - Onde o main.py lia o mini ábaco (num_display), aqui se lê o valor dos
     blocos nos leitores: dezena (esquerda) * 10 + unidade (direita).
   ========================================================================= */
(() => {
  "use strict";

  const CB = window.CB;
  const lcd = CB.lcd;
  const dicaEl = document.getElementById("dica-jogo");

  /* ------------------------------------------------------------------
     Infra: cancelamento ao desligar, cliques e esperas
     ------------------------------------------------------------------ */
  class Cancelado extends Error {}
  let sessao = {};                                   // muda a cada liga/desliga
  const verificar = (s) => { if (s !== sessao || !CB.ligado()) throw new Cancelado(); };

  const pend = { voltar: false, rolar: false, confirmar: false };
  window.addEventListener("cb:botao", (e) => {
    if (e.detail.estado === "down" && CB.ligado()) pend[e.detail.nome] = true;
  });
  function limparPend() { pend.voltar = pend.rolar = pend.confirmar = false; }
  function lerPend() { const c = { ...pend }; limparPend(); return c; }

  // time.sleep(): como no ESP32, cliques durante a espera são descartados
  async function dormir(ms) {
    const s = sessao;
    await new Promise((r) => setTimeout(r, ms));
    verificar(s);
    limparPend();
  }
  // intervalo de leitura dos botões (os cliques ficam guardados)
  async function esperar(ms) {
    const s = sessao;
    await new Promise((r) => setTimeout(r, ms));
    verificar(s);
  }
  async function tocarTom(freq, ms) {
    const s = sessao;
    await CB.tom(freq, ms);
    verificar(s);
    limparPend();
  }

  // time.ticks_us(): os navegadores arredondam o relógio, então somamos um
  // pequeno ruído para os últimos dígitos não ficarem sempre iguais.
  const ticksUs = () => Math.floor(performance.now() * 1000) + Math.floor(Math.random() * 100);

  const valorLeitor = () => CB.leitor.valor();
  const numDisplay = () => { const v = valorLeitor(); return v === null ? 0 : v; };
  const limparLeitores = () => CB.leitor.limpar();

  /* ------------------------------------------------------------------
     Sons
     ------------------------------------------------------------------ */
  const tocarClick = () => tocarTom(300, 15);
  const somLigar = () => tocarTom(1000, 200);
  const somConfirmar = () => tocarTom(800, 100);
  const somErro = () => tocarTom(250, 500);
  async function somAcerto() {
    await tocarTom(1200, 150);
    await dormir(50);
    await tocarTom(1500, 200);
  }
  async function somVitoria() {
    for (const [f, d] of [[523, 120], [659, 120], [784, 120], [1047, 350]]) {
      await tocarTom(f, d);
      await dormir(30);
    }
  }

  async function somVitoriaLonga() {
    const notas = [
      [523, 120], [659, 120], [784, 120], [1047, 240], [784, 120], [1047, 120], [1319, 360],
      [1175, 120], [1319, 120], [1568, 120], [1319, 240], [1568, 120], [1760, 120], [2093, 360],
      [1760, 150], [1568, 150], [1319, 150], [1568, 150], [2093, 700],
    ];
    for (const [f, d] of notas) { await tocarTom(f, d); await dormir(25); }
  }

  /* ------------------------------------------------------------------
     Estado do jogo
     ------------------------------------------------------------------ */
  let estado, estadoSalvo, ultimoNum;
  let nivel, modo, operacao;
  let dadoMin, dadoMax, dado2Min, dado2Max;
  let dado1, dado2, dezenaBase, divBase, valInicial, valSecundaria, respostaCerta;
  let questao, acertos, erros, caixaDisp;
  let somasInvalidas = new Set();
  let previewAtivo = false;

  function resetarEstado() {
    estado = "INICIO"; estadoSalvo = ""; ultimoNum = -1;
    nivel = ""; modo = ""; operacao = "";
    dadoMin = 0; dadoMax = 5; dado2Min = null; dado2Max = null;
    dado1 = 0; dado2 = 0; dezenaBase = 10; divBase = 1;
    valInicial = 0; valSecundaria = 0; respostaCerta = 0;
    questao = 0; acertos = 0; erros = 0; caixaDisp = []; somasInvalidas = new Set();
    previewAtivo = false;
  }
  resetarEstado();

  /* ------------------------------------------------------------------
     Saída: LCD
     ------------------------------------------------------------------ */
  // No LCD, * e / aparecem como os caracteres especiais × e ÷ (matriz 5x8 pixels)
  const SIM = { "+": "+", "-": "-", "*": "×", "/": "÷", "?": "?", "": "" };
  const sim = (o) => (o in SIM ? SIM[o] : o);
  const printLcd = (l1, l2 = "") => lcd.print(l1, l2);
  // Centraliza na linha de 16 colunas; se sobrar espaço ímpar, a caixa extra fica antes do texto
  const centro = (t) => " ".repeat(Math.ceil((16 - t.length) / 2)) + t;
  const atualizarLinha1 = (t) => lcd.linha1(t);
  const TEXTO_DESLIGADO = "Clique na chave à esquerda do aparelho para ligar.";
  const dica = (t) => { dicaEl.textContent = t; };

  function formatarLinhaRole() {
    if (nivel === "1") return `  ${sim(operacao)}   = `;
    if (nivel === "2") return `${valInicial} ${sim(operacao)}   = `;
    if (nivel === "3") {
      if (modo === "CAIXA") return "  +   = ";
      if (modo === "DEZENA") return `   +   = ${valSecundaria}`;
    }
    if (nivel === "4") {
      if (operacao === "*") return "  ×   = ";
      if (operacao === "/") return `${valInicial} ÷   = `;
    }
    if (nivel === "5") return `${valInicial} ${sim(operacao)}   = `;
    return "";
  }

  function formatarLinhaRolando(d1, d2) {
    if (nivel === "1") return `${d1} ${sim(operacao)} ${d2} = `;
    if (nivel === "2") return `${valInicial} ${sim(operacao)} ${d1 + d2} = `;
    if (nivel === "3") {
      if (modo === "CAIXA") return `${d1} + ${d2} = `;
      if (modo === "DEZENA") return `${dezenaBase + d1 + d2} +   = ${valSecundaria}`;
    }
    if (nivel === "4") {
      if (operacao === "*") return `${d1} × ${d2} = `;
      if (operacao === "/") return `${valInicial} ÷ ${d1 + d2} = `;
    }
    if (nivel === "5") return `${valInicial} ${sim(operacao)} ${d1 + d2} = `;
    return "";
  }

  function formatarCaixa(disponiveis) {
    let s = "Use: ";
    for (let n = 1; n <= 9; n++) s += disponiveis.includes(n) ? String(n) : " ";
    return s;
  }

  function mostrarTelaRole() {
    previewAtivo = false;
    dica("Segure Rolar para girar os dados e solte para parar.");
    if (nivel === "3" && modo === "CAIXA") printLcd("Role os dados!", formatarCaixa(caixaDisp));
    else printLcd(formatarLinhaRole(), "Role os dados!");
  }

  // Linha de cima da pergunta; v = valor dos blocos (ou null se vazio)
  function linhaPergunta(v) {
    if (nivel === "3" && modo === "CAIXA") {
      const esc = v === null ? [] : interpretarEntradaCaixa(v);
      return `${dado1} + ${dado2} = ${esc.join(" + ")}`;
    }
    if (nivel === "3" && modo === "DEZENA") {
      return v === null ? `${valInicial} +   = ${valSecundaria}` : `${valInicial} + ${v} = ${valSecundaria}`;
    }
    return `${valInicial} ${sim(operacao)} ${valSecundaria} = ${v === null ? "" : v}`;
  }

  // Feche a Caixa: mostra o "+" entre os leitores e soma os blocos na leitura
  function atualizarVisualCaixa() {
    const on = nivel === "3" && modo === "CAIXA" &&
      (estado === "ROLE" || estado === "RESPONDA" || estado === "CONFIRMAR_SAIDA");
    document.body.classList.toggle("modo-caixa", on);
    CB.leitor.modoSoma(on);
  }

  function mostrarTelaQuestao() {
    if (nivel === "3" && modo === "CAIXA") dica("Coloque 1 ou 2 blocos nos leitores (eles são somados) e clique em Confirmar.");
    else dica("Arraste os blocos para os leitores e clique em Confirmar.");
    if (nivel === "3" && modo === "CAIXA") printLcd(`${dado1} + ${dado2} = `, formatarCaixa(caixaDisp));
    else printLcd(linhaPergunta(null));
    previewAtivo = true;
    atualizarPreview();
  }

  // Mostra no LCD, ao vivo, o que está sobre os leitores (como no PDF)
  function atualizarPreview() {
    if (!previewAtivo || estado !== "RESPONDA") return;
    atualizarLinha1(linhaPergunta(valorLeitor()));
  }
  window.addEventListener("cb:leitura", atualizarPreview);

  /* ------------------------------------------------------------------
     Regras auxiliares
     ------------------------------------------------------------------ */
  function rolarOperacao() {
    const opcoes = nivel === "4" || nivel === "5" ? ["*", "/"] : ["+", "-"];
    return opcoes[ticksUs() % 2];
  }

  // Níveis 4 e 5 (tabuada e números maiores)
  const nivelMult = () => nivel === "4" || nivel === "5";

  // Nível 5: dividendos de 4 a 100 que têm algum divisor de 2 a 14 com resultado exato (>= 2)
  const divisoresN5 = (n) => { const r = []; for (let d = 2; d <= 14; d++) if (n % d === 0 && n / d >= 2) r.push(d); return r; };
  const DIVIDENDOS_N5 = []; for (let n = 4; n <= 100; n++) if (divisoresN5(n).length) DIVIDENDOS_N5.push(n);

  function prepararNovaRodada() {
    if (modo === "MISTO") {
      if (nivelMult()) {
        operacao = rolarOperacao();
        if (nivel === "4") {
          if (operacao === "*") { dadoMin = 0; dadoMax = 7; dado2Min = null; dado2Max = null; }
          else { dadoMin = 0; dadoMax = 5; dado2Min = 1; dado2Max = 5; }
        }
      } else {
        operacao = "?";
      }
    }

    if (nivel === "3" && modo === "DEZENA") {
      dezenaBase = ((ticksUs() % 8) + 1) * 10;
      valSecundaria = dezenaBase + 10;
    } else if (nivel === "4" && operacao === "/") {
      // só tabuada: divisor e resultado de 1 a 10
      divBase = (ticksUs() % 10) + 1;
      const quociente = (Math.floor(ticksUs() / 7) % 10) + 1;
      valInicial = divBase * quociente;
    } else if (nivel === "5") {
      if (operacao === "*") valInicial = (ticksUs() % 19) + 2;                          // sorteio de 2 a 20
      else valInicial = DIVIDENDOS_N5[Math.floor(ticksUs() / 3) % DIVIDENDOS_N5.length]; // dividendo
    }

    mostrarTelaRole();
  }

  // Divide um divisor n em dois dados (faixas válidas de cada nível)
  function dividirEmDados(n) {
    if (nivel === "5") { const d2 = Math.min(7, n - 1); return [n - d2, d2]; }
    const d2 = Math.min(5, Math.max(1, n));
    return [n - d2, d2];
  }

  // Divisão exata: ajusta os dados para o divisor mais próximo que divide o dividendo
  function ajustarDivisorExato(d1, d2) {
    const dMin = nivel === "5" ? 2 : 1, dMax = nivel === "5" ? 14 : 10;
    const ok = (d) => d >= dMin && d <= dMax && valInicial % d === 0 &&
      (nivel === "5" ? valInicial / d >= 2 : valInicial / d <= 10);
    const soma = d1 + d2;
    if (ok(soma)) return [d1, d2];

    const validos = [];
    for (let d = dMin; d <= dMax; d++) if (ok(d)) validos.push(d);
    let melhor = nivel === "5" ? divisoresN5(valInicial)[0] : divBase;
    if (validos.length) {
      melhor = validos[0];
      for (const d of validos) if (Math.abs(d - soma) < Math.abs(melhor - soma)) melhor = d;
    }
    const [novoD1, novoD2] = dividirEmDados(melhor);
    CB.setDados(novoD1, novoD2);
    return [novoD1, novoD2];
  }

  async function rolarDados(x1, y1, x2, y2) {
    if (x2 === null || x2 === undefined) x2 = x1;
    if (y2 === null || y2 === undefined) y2 = y1;

    const momentoPress = ticksUs();
    let d1 = (momentoPress % (y1 - x1 + 1)) + x1;
    let d2 = (Math.floor(momentoPress / 100) % (y2 - x2 + 1)) + x2;

    if (nivel === "3" && modo === "CAIXA") printLcd(formatarLinhaRolando(d1, d2), formatarCaixa(caixaDisp));
    else printLcd(formatarLinhaRolando(d1, d2), "Rolando...");

    // Gira enquanto o jogador mantiver o botão pressionado
    while (CB.botoes.rolar) {
      d1 = d1 < y1 ? d1 + 1 : x1;
      d2 = d2 < y2 ? d2 + 1 : x2;
      CB.setDados(d1, d2);
      atualizarLinha1(formatarLinhaRolando(d1, d2));
      await tocarClick();
      await dormir(50);
    }

    // Desaceleração independente ao soltar
    const momentoSoltar = ticksUs();
    const giros1 = (momentoSoltar % 10) + 10;
    const giros2 = (Math.floor(momentoSoltar / 10) % 10) + 10;
    let atraso = 50;

    for (let passo = 0; passo < Math.max(giros1, giros2); passo++) {
      if (passo < giros1) d1 = d1 < y1 ? d1 + 1 : x1;
      if (passo < giros2) d2 = d2 < y2 ? d2 + 1 : x2;
      CB.setDados(d1, d2);
      atualizarLinha1(formatarLinhaRolando(d1, d2));
      await tocarClick();
      await dormir(atraso);
      atraso += 15;
    }
    return [d1, d2];
  }

  function temJogadaCaixa(alvo, disponiveis) {
    if (disponiveis.includes(alvo)) return true;
    for (const x of disponiveis) {
      const y = alvo - x;
      if (y !== x && disponiveis.includes(y)) return true;
    }
    return false;
  }

  function interpretarEntradaCaixa(valor) {
    const d1 = Math.floor(valor / 10);
    const d2 = valor % 10;
    if (d1 === 0 && d2 > 0) return [d2];
    if (d2 === 0 && d1 > 0) return [d1];
    if (d1 > 0 && d2 > 0 && d1 !== d2) return [d1, d2];
    return [];
  }

  /* ------------------------------------------------------------------
     Níveis 6 e 7: questões com tempo (a resposta vale só de colocar os blocos
     nos leitores, sem Confirmar). A barra na última fileira de pixels da 2ª
     linha do LCD mostra o tempo. Caracteres especiais usados (máx. 8 na CGRAM
     do HD44780): × ÷ √ ³ ₂ ₃ ₅ °
     ------------------------------------------------------------------ */
  const TEMPO_N6_MS = 15000;
  const TEMPO_N7_MS = 10000;

  // Nível 7: banco de 50 questões em 5 faixas de dificuldade (10 em cada).
  // Sorteiam-se 2 de cada faixa, da mais fácil para a mais difícil = 10 questões.
  const BANCO_N7 = [
    [ // 1: contas de cabeça
      ["17+16=", 33], ["86-19=", 67], ["25+48=", 73], ["94-37=", 57], ["38+29=", 67],
      ["72-48=", 24], ["56+27=", 83], ["100-63=", 37], ["45+39=", 84], ["91-58=", 33],
    ],
    [ // 2: multiplicação e divisão
      ["12×7=", 84], ["125÷5=", 25], ["13×6=", 78], ["15×5=", 75], ["14×7=", 98],
      ["8×11=", 88], ["144÷12=", 12], ["96÷8=", 12], ["91÷7=", 13], ["17×4=", 68],
    ],
    [ // 3: potências e raízes
      ["3^4=", 81], ["³√64=", 4], ["2^6=", 64], ["3^3=", 27], ["9^2=", 81],
      ["7^2=", 49], ["√81=", 9], ["√144=", 12], ["³√27=", 3], ["³√125=", 5],
    ],
    [ // 4: logaritmos
      ["log₅625=", 4], ["ln(1)=", 0], ["log₂64=", 6], ["log₂32=", 5], ["log₃81=", 4],
      ["log₃27=", 3], ["log₅125=", 3], ["log(1000)=", 3], ["ln(e^5)=", 5], ["log₂1024=", 10],
    ],
    [ // 5: trigonometria e derivadas
      ["sen(45°)×√2=", 1], ["[3+7x]'=", 7], ["[x^3]'(2)=", 12], ["[x^2]'(5)=", 10], ["[e^x]'(0)=", 1],
      ["[sen x]'(0)=", 1], ["cos(60°)×50=", 25], ["sen(30°)×90=", 45], ["tg(45°)+9=", 10], ["[x^4]'(2)=", 32],
    ],
  ];
  const aleatorio = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  function embaralhar(v) {
    for (let i = v.length - 1; i > 0; i--) { const j = aleatorio(0, i); [v[i], v[j]] = [v[j], v[i]]; }
    return v;
  }
  function sortearQuestoesN7() {
    const q = [];
    for (const faixa of BANCO_N7) {
      const pool = [...faixa];
      for (let k = 0; k < 2; k++) q.push(pool.splice(aleatorio(0, pool.length - 1), 1)[0]);
    }
    return q;
  }
  // Nível 6: 10 contas misturando + - × ÷ (3 somas, 3 subtrações, 2 multiplicações, 2 divisões)
  function gerarQuestoesN6() {
    return embaralhar(["+", "+", "+", "-", "-", "-", "×", "×", "÷", "÷"]).map((op) => {
      let a, b, r;
      if (op === "+") { a = aleatorio(12, 70); b = aleatorio(11, 99 - a); r = a + b; }
      else if (op === "-") { a = aleatorio(30, 99); b = aleatorio(11, a - 10); r = a - b; }
      else if (op === "×") { do { a = aleatorio(3, 15); b = aleatorio(3, 9); } while (a * b > 99); r = a * b; }
      else { b = aleatorio(3, 12); r = aleatorio(3, 12); a = b * r; }
      return [`${a}${op}${b}=`, r];
    });
  }

  let desafio = [], segIdx = 0, segInicio = 0, segTempo = TEMPO_N7_MS;

  function mostrarQuestaoTempo() {
    limparLeitores();
    printLcd(desafio[segIdx][0], "");
    lcd.barra(80);
    segInicio = performance.now();
  }

  /* ------------------------------------------------------------------
     Menus
     ------------------------------------------------------------------ */
  const TELAS_NIVEIS = {
    0: " 1   2    3   4 ",
    1: "[1]  2    3   4 ",
    2: " 1  [2]   3   4 ",
    3: " 1   2   [3]  4 ",
    4: " 1   2    3  [4]",
  };
  const TELAS_SOMA_SUBT = {
    1: ["    [1-Soma]    ", "2-Subt  3-Misto "],
    2: [" [2-Subtracao]  ", "1-Soma  3-Misto "],
    3: ["   [3-Misto]    ", "1-Soma  2-Subt  "],
  };
  const PADRAO_SOMA_SUBT = ["Modos:  1-Soma  ", "2-Subt  3-Misto "];
  const TELAS_NIVEL3 = {
    1: ["[Feche a Caixa ]", " 2-Prox. Dezena "],
    2: ["[Proxima dezena]", "1-Feche a Caixa "],
  };
  const PADRAO_NIVEL3 = ["Modos: 1-F.Caixa", " 2-Prox. Dezena "];
  const TELAS_NIVEL4 = {
    1: [" [1-Multiplic.] ", "2-Divs  3-Misto "],
    2: ["   [2-Divisao]  ", "1-Mult  3-Misto "],
    3: ["   [3-Misto]    ", "1-Mult  2-Divs  "],
  };
  const PADRAO_NIVEL4 = ["Modos:  1-Mult  ", "2-Divs  3-Misto "];

  // Redesenha o menu só quando o número lido mudou
  function desenharMenu(tabela, padrao) {
    const n = numDisplay();
    if (n !== ultimoNum) {
      const t = tabela[n] || padrao;
      printLcd(t[0], t[1]);
      ultimoNum = n;
    }
    return n;
  }
  const NOMES_NIVEIS = {
    1: "Soma e Subtracao", 2: "Acumulativo", 3: "Caixa e Dezena", 4: "Tabuada",
    5: "Mult. e Divisao", 6: "Contra o Tempo", 7: "Desafio Final",
  };
  // Nível escolhido: exatamente 1 bloco (de 1 a 7), na dezena ou na unidade; senão 0
  function nivelLido() {
    const [d, u] = CB.leitor.blocos();
    const v = d !== null && u === null ? d : u !== null && d === null ? u : null;
    return v !== null && v >= 1 && v <= 7 ? v : 0;
  }
  const dicaMenu = () => dica("Coloque o bloco com o número da opção no leitor da unidade e clique em Confirmar.");

  async function iniciarModo(novoNivel, mensagem) {
    printLcd(mensagem, "Selecionado!");
    nivel = novoNivel;
    estado = "ROLE";
    atualizarVisualCaixa();
    await somConfirmar();
    await dormir(1000);
  }

  /* ------------------------------------------------------------------
     Um passo do loop principal (uma volta do while True do main.py)
     ------------------------------------------------------------------ */
  async function passo() {
    const c = lerPend();

    // --- Tratamento global do botão Voltar ---
    if (c.voltar) {
      if (estado === "ROLE" || estado === "RESPONDA") {
        estadoSalvo = estado;
        estado = "CONFIRMAR_SAIDA";
        previewAtivo = false;
        dica("Confirmar = sair do jogo. Rolar ou Voltar = continuar.");
        printLcd("Sair do jogo?");
        c.voltar = false;
        c.rolar = false;
      } else if (estado === "TEMPO") {
        limparLeitores();
        estado = "NIVEIS";
        ultimoNum = -1;
        c.voltar = false;
        c.confirmar = false;
      } else if (["1", "2", "3", "4", "5", "6", "7"].includes(estado)) {
        limparLeitores();
        estado = "NIVEIS";
        ultimoNum = -1;
        c.voltar = false;
      } else if (estado === "NIVEIS" || estado === "FIM") {
        estado = "INICIO";
        c.voltar = false;
      }
    }

    // --- TELA INICIAL ---
    if (estado === "INICIO") {
      dica("");
      await somLigar();
      printLcd(centro("Conta"), centro("Blocos"));
      await dormir(2000);
      estado = "NIVEIS";
      limparLeitores();
      ultimoNum = -1;
      CB.setDados(0, 0);
      questao = 0;
      acertos = 0;
      erros = 0;
    }

    // --- CONFIRMAÇÃO DE SAÍDA ---
    else if (estado === "CONFIRMAR_SAIDA") {
      if (c.confirmar) {
        CB.setDados(0, 0);
        limparLeitores();
        estado = "INICIO";
      } else if (c.rolar || c.voltar) {
        estado = estadoSalvo;
        if (estado === "ROLE") mostrarTelaRole();
        else if (estado === "RESPONDA") mostrarTelaQuestao();
      }
    }

    // --- SELEÇÃO DE NÍVEL ---
    else if (estado === "NIVEIS") {
      dica("Coloque o bloco do nível (1 a 7) em qualquer leitor e clique em Confirmar.");
      const nv = nivelLido();
      if (nv !== ultimoNum) {
        if (nv === 0) printLcd(centro("Selecione um"), centro("nivel de 1 a 7"));
        else printLcd(centro(`Nivel ${nv}`), centro(NOMES_NIVEIS[nv]));
        ultimoNum = nv;
      }
      if (c.confirmar && nv >= 1) {
        estado = String(nv);
        nivel = estado;
        await somConfirmar();
        limparLeitores();
        ultimoNum = -1;
        if (nv === 6) { printLcd(centro("+ - × ÷"), centro("Pronto?")); dica("Confirmar = começar. Voltar = menu."); }
        else if (nv === 7) { printLcd(centro("Pronto?"), ""); dica("Confirmar = começar. Voltar = menu."); }
      }
    }

    // --- NÍVEIS 6 E 7: "Pronto?" ---
    else if (estado === "6" || estado === "7") {
      if (c.confirmar) {
        nivel = estado;
        desafio = nivel === "6" ? gerarQuestoesN6() : sortearQuestoesN7();
        segTempo = nivel === "6" ? TEMPO_N6_MS : TEMPO_N7_MS;
        segIdx = 0;
        estado = "TEMPO";
        dica("Coloque a resposta nos leitores. Não precisa confirmar!");
        mostrarQuestaoTempo();
      }
    }

    // --- NÍVEIS 6 E 7: questões com tempo ---
    else if (estado === "TEMPO") {
      const restante = segTempo - (performance.now() - segInicio);
      const resp = desafio[segIdx][1];
      if (valorLeitor() === resp) {
        lcd.barra(0);
        await somAcerto();
        segIdx += 1;
        if (segIdx >= desafio.length) {
          estado = "FIM";
          dica("Confirmar ou Rolar = jogar de novo. Voltar = menu.");
          limparLeitores();
          printLcd(centro("Parabens!!!"), centro("Vc e incrivel!"));
          await somVitoriaLonga();
        } else {
          mostrarQuestaoTempo();
        }
      } else if (restante <= 0) {
        limparLeitores();
        printLcd(centro("Nao foi dessa"), centro("vez"));
        await somErro();
        await dormir(2000);
        estado = "INICIO";
      } else {
        lcd.barra((80 * restante) / segTempo);
      }
    }

    // --- NÍVEL 1 ---
    else if (estado === "1") {
      dicaMenu();
      const n = desenharMenu(TELAS_SOMA_SUBT, PADRAO_SOMA_SUBT);
      if (c.confirmar && n >= 1 && n <= 3) {
        dado2Min = null; dado2Max = null;
        let msg;
        if (n === 1) { modo = "SOMA"; operacao = "+"; dadoMin = 0; dadoMax = 5; msg = "Modo Soma"; }
        else if (n === 2) { modo = "SUBTRACAO"; operacao = "-"; dadoMin = 0; dadoMax = 7; msg = "Modo Subtracao"; }
        else { modo = "MISTO"; operacao = "?"; dadoMin = 0; dadoMax = 7; msg = "Modo Misto"; }
        await iniciarModo("1", msg);
        limparLeitores();
        prepararNovaRodada();
      }
    }

    // --- NÍVEL 2 ---
    else if (estado === "2") {
      dicaMenu();
      const n = desenharMenu(TELAS_SOMA_SUBT, PADRAO_SOMA_SUBT);
      if (c.confirmar && n >= 1 && n <= 3) {
        dadoMin = 1; dadoMax = 6;
        dado2Min = null; dado2Max = null;
        let msg;
        if (n === 1) { modo = "SOMA"; operacao = "+"; valInicial = 0; msg = "Modo Soma"; }
        else if (n === 2) { modo = "SUBTRACAO"; operacao = "-"; valInicial = 99; msg = "Modo Subtracao"; }
        else { modo = "MISTO"; operacao = "?"; valInicial = 49; msg = "Modo Misto"; }
        await iniciarModo("2", msg);
        limparLeitores();
        prepararNovaRodada();
      }
    }

    // --- NÍVEL 3 ---
    else if (estado === "3") {
      dicaMenu();
      const n = desenharMenu(TELAS_NIVEL3, PADRAO_NIVEL3);
      if (c.confirmar && n >= 1 && n <= 2) {
        let msg;
        if (n === 1) {
          modo = "CAIXA";
          dadoMin = 0; dadoMax = 6;
          dado2Min = null; dado2Max = null;
          caixaDisp = [1, 2, 3, 4, 5, 6, 7, 8, 9];
          somasInvalidas = new Set();
          msg = "Feche a Caixa";
        } else {
          modo = "DEZENA";
          dadoMin = 0; dadoMax = 5;
          dado2Min = 0; dado2Max = 4;
          msg = "Proxima Dezena";
        }
        await iniciarModo("3", msg);
        if (modo === "CAIXA") {
          printLcd("Some os blocos", "nos leitores");
          await dormir(3000);
        }
        limparLeitores();
        prepararNovaRodada();
      }
    }

    // --- NÍVEIS 4 E 5 ---
    else if (estado === "4" || estado === "5") {
      dicaMenu();
      const n = desenharMenu(TELAS_NIVEL4, PADRAO_NIVEL4);
      if (c.confirmar && n >= 1 && n <= 3) {
        const n5 = estado === "5";
        let msg;
        // nível 4: dados 0-7 (×) e 0-5 + 1-5 (÷); nível 5: os dois dados de 1 a 7 (soma de 2 a 14)
        const faixa = (mult) => {
          if (n5) { dadoMin = 1; dadoMax = 7; dado2Min = 1; dado2Max = 7; }
          else if (mult) { dadoMin = 0; dadoMax = 7; dado2Min = null; dado2Max = null; }
          else { dadoMin = 0; dadoMax = 5; dado2Min = 1; dado2Max = 5; }
        };
        if (n === 1) { modo = "MULT"; operacao = "*"; faixa(true); msg = "Modo Multiplic."; }
        else if (n === 2) { modo = "DIVS"; operacao = "/"; faixa(false); msg = "Modo Divisao"; }
        else { modo = "MISTO"; operacao = ""; faixa(true); msg = "Modo Misto"; }
        await iniciarModo(estado, msg);
        limparLeitores();
        prepararNovaRodada();
      }
    }

    // --- ROLAR DADOS E MONTAR QUESTÃO ---
    else if (estado === "ROLE") {
      if (modo !== "CAIXA" && questao >= 5) {
        estado = "FIM";
        dica("Confirmar ou Rolar = jogar de novo. Voltar = menu.");
        if (acertos === 0) {
          printLcd("  0 acertos :(  ", "Tente novamente!");
        } else {
          printLcd("   Parabens!!   ", ` Acertou ${acertos} de 5 `);
          await somVitoria();
        }
      } else if (c.rolar) {
        [dado1, dado2] = await rolarDados(dadoMin, dadoMax, dado2Min, dado2Max);

        if (modo === "MISTO" && (nivel === "1" || nivel === "2")) operacao = rolarOperacao();

        if (nivel === "1") {
          if (operacao === "-" && dado1 < dado2) {
            [dado1, dado2] = [dado2, dado1];
            CB.setDados(dado1, dado2);
          }
          valInicial = dado1;
          valSecundaria = dado2;
          respostaCerta = operacao === "+" ? dado1 + dado2 : dado1 - dado2;
        } else if (nivel === "2") {
          valSecundaria = dado1 + dado2;
          if (modo === "MISTO") {
            if (operacao === "-" && valInicial < valSecundaria) operacao = "+";
            else if (operacao === "+" && valInicial + valSecundaria > 99) operacao = "-";
          }
          respostaCerta = operacao === "+" ? valInicial + valSecundaria : valInicial - valSecundaria;
        } else if (nivel === "3") {
          if (modo === "CAIXA") {
            if (dado1 + dado2 === 0) {
              dado1 = 1; // garante intervalo [1, 12]
              CB.setDados(dado1, dado2);
            }
            respostaCerta = dado1 + dado2;

            // Não repete uma soma inválida: se esta soma já deu "Role dnv" com as caixas
            // atuais, troca os dados por outra soma que ainda não tinha saído inválida
            if (!temJogadaCaixa(respostaCerta, caixaDisp) && somasInvalidas.has(respostaCerta)) {
              const cand = [];
              for (let a = 0; a <= 6; a++) for (let b = 0; b <= 6; b++) {
                if (a + b >= 1 && !somasInvalidas.has(a + b)) cand.push([a, b]);
              }
              [dado1, dado2] = cand[ticksUs() % cand.length];
              CB.setDados(dado1, dado2);
              respostaCerta = dado1 + dado2;
            }

            if (!temJogadaCaixa(respostaCerta, caixaDisp)) {
              somasInvalidas.add(respostaCerta);
              atualizarLinha1(`${dado1} + ${dado2} = Role dnv`);
              await somErro();
              return;
            }
          } else if (modo === "DEZENA") {
            valInicial = dezenaBase + dado1 + dado2;
            respostaCerta = valSecundaria - valInicial;
          }
        } else if (nivel === "4" || nivel === "5") {
          if (operacao === "*" && nivel === "4") {
            valInicial = dado1;
            valSecundaria = dado2;
            respostaCerta = dado1 * dado2;
          } else if (operacao === "*") {
            // nível 5: 1º número sorteado (2 a 20), 2º vem dos dados (2 a 14); produto <= 99
            let b = dado1 + dado2;
            const maxB = Math.floor(99 / valInicial);
            if (b > maxB) { b = maxB; [dado1, dado2] = dividirEmDados(b); CB.setDados(dado1, dado2); }
            valSecundaria = b;
            respostaCerta = valInicial * b;
          } else if (operacao === "/") {
            [dado1, dado2] = ajustarDivisorExato(dado1, dado2);
            valSecundaria = dado1 + dado2;
            respostaCerta = Math.floor(valInicial / valSecundaria);
          }
        }

        limparLeitores();
        estado = "RESPONDA";
        mostrarTelaQuestao();
      }
    }

    // --- VALIDAÇÃO DA RESPOSTA ---
    else if (estado === "RESPONDA") {
      if (c.confirmar) {
        previewAtivo = false;
        const v = numDisplay();

        if (nivel === "3" && modo === "CAIXA") {
          const escolhidos = interpretarEntradaCaixa(v);
          const soma = escolhidos.reduce((a, b) => a + b, 0);
          const jogadaValida = escolhidos.length > 0 && escolhidos.every((n) => caixaDisp.includes(n)) && soma === respostaCerta;

          if (jogadaValida) {
            caixaDisp = caixaDisp.filter((n) => !escolhidos.includes(n));
            somasInvalidas = new Set();   // caixas mudaram: as somas inválidas valem de novo
            printLcd(`${dado1} + ${dado2} = ${escolhidos.join(" + ")}`, formatarCaixa(caixaDisp));
            await somAcerto();
            await dormir(1500);
            limparLeitores();

            if (caixaDisp.length === 0) {
              printLcd("Fechou a caixa!", "   Parabens!!   ");
              dica("Confirmar ou Rolar = jogar de novo. Voltar = menu.");
              await somVitoria();
              estado = "FIM";
            } else {
              estado = "ROLE";
              prepararNovaRodada();
            }
          } else {
            printLcd("Jogada invalida!", formatarCaixa(caixaDisp));
            await somErro();
            await dormir(1500);
            limparLeitores();
            mostrarTelaQuestao();
          }
        } else {
          const linhaResp = nivel === "3" && modo === "DEZENA"
            ? `${valInicial} + ${v} = ${valSecundaria}`
            : `${valInicial} ${sim(operacao)} ${valSecundaria} = ${v}`;

          if (v === respostaCerta) {
            printLcd(linhaResp, "Correto!");
            await somAcerto();
            erros = 0;
            questao += 1;
            acertos += 1;
            if (nivel === "2") valInicial = respostaCerta;
            await dormir(1500);
            limparLeitores();
            estado = "ROLE";
            if (questao < 5) prepararNovaRodada();
          } else if (erros < 2) {
            printLcd(linhaResp, "Erro! Tente dnv");
            await somErro();
            erros += 1;
            await dormir(1500);
            limparLeitores();
            mostrarTelaQuestao();
          } else {
            printLcd(linhaResp, `Resp: ${respostaCerta}`);
            await somErro();
            erros = 0;
            questao += 1;
            await dormir(1500);
            limparLeitores();
            estado = "ROLE";
            if (questao < 5) prepararNovaRodada();
          }
        }
      }
    }

    // --- FIM DE JOGO ---
    else if (estado === "FIM") {
      if (c.confirmar || c.rolar) estado = "INICIO";
    }

    atualizarVisualCaixa();
  }

  /* ------------------------------------------------------------------
     Liga/desliga
     ------------------------------------------------------------------ */
  async function executar() {
    try {
      for (;;) {
        await passo();
        await esperar(10);
      }
    } catch (err) {
      if (!(err instanceof Cancelado)) console.error(err);
    }
  }

  window.addEventListener("cb:energia", (e) => {
    sessao = {};            // cancela qualquer execução em andamento
    limparPend();
    resetarEstado();
    limparLeitores();
    CB.setDados(0, 0);
    atualizarVisualCaixa();
    dica(e.detail ? "" : TEXTO_DESLIGADO);
    if (e.detail) executar();
  });

  // Auxiliar para testes automáticos
  CB.dbg = () => ({ valInicial, valSecundaria, desafio, segIdx, somasInvalidas: [...somasInvalidas], estado, nivel, modo, operacao, respostaCerta, questao, acertos, erros, dado1, dado2, caixaDisp: [...caixaDisp] });
})();
