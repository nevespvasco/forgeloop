# Relatório QA Autopilot — Cenário 5 (marketplace farm-to-restaurant, tarefa enorme multi-domínio)

Método: análise dirigida de código + ADR-0099/0100/0108 + execução real de `planBatch`/`estimateFraction`/`recordSpend`/`mayContinue`
(scripts em `/tmp/qa-autopilot-5/`, cópia sem alterar o repo). Não lancei a app Electron (ver "Não testado"). Sem modelo real: qualidade do código gerado NÃO testável.

## Veredicto
O orquestrador **não recusa nem parte** uma tarefa grande demais: o pior caso (XL que nunca cabe na janela) fica em "Waiting for room" para sempre, com mensagem enganadora.
Os limites duros existem e são sensatos (fix attempts ≤10, sub-agentes ≤4, reserva ≤60 %, 2000 linhas de histórico), mas o contexto com ADRs rebenta o orçamento de 60 KB e a "projeção" tem lacunas silenciosas.
Nada disto viola os invariantes de segurança do AGENTS.md; são falhas de explicabilidade/escala.

## O que funcionou
- `planBatch` é puro, rápido (5000 tarefas S em ~1 ms), respeita prioridade, salta a que não cabe e pega numa menor; `remaining=0`, `NaN` → nada arranca (falha fechada).
- `slots=0` → `no-slot`; reserva descontada do orçamento; `recordSpend` rejeita 0, >1, NaN; amostras limitadas a 12; schema do histórico `gt(0).max(1)`.
- Sub-agentes: `HARD_LIMIT=4`, S/M nunca dividem, sem `budgetAllows` → 0 (subagents.ts); `maxFixAttempts` 1..10 no schema, mensagens "attempt X of N" (lifecycle.ts:130) e `blockReason` com textos legíveis (failure.ts).
- Linhas de tarefas limitadas (`MAX_TASK_ROWS=2000`, store.ts:64); scheduler não sobrepõe avaliações (`running ??=`).
- Contexto 20c059a: ficheiros de instruções vêm primeiro; caminhos inexistentes ignorados.

## O que falhou

F-5.1 | grave | projeção/recusa | `planBatch({tasks:[XL], remaining:1, history:{XL:[.9,.9,.9]}, reserveFraction:.2})` (ou XL com remaining 0.6) | Esperado: tarefa maior que a janela inteira (0.9×1.15 > 1−0.2) é recusada/devolvida com "grande demais, parte-a" ; obtido: `deferred reason 'does-not-fit'` e o scheduler grava `reason: 'Waiting for room in the allowance window.'` em cada avaliação, para sempre — esperar pelo reset nunca ajuda | scheduler.ts:43,105; projection.ts:77-81 | distinguir "não cabe agora" (espera reset, mostrar `resetAt`) de "nunca cabe" (estado blocked/needs-split com texto próprio e pedido ao utilizador para decompor); não existe nenhum caminho de decomposição em `src/core/editions/autopilot` (grep split/decompos vazio) | verificado

F-5.2 | grave | contexto da tarefa | Tarefa com título arquitetural/API/dados (o cenário 5 é-o) → `contextInclude` = `[AGENTS.md, CLAUDE.md, CONTEXT.md, docs/adr, src]` com `maxBytes: 60_000` | Esperado: instruções + ADRs relevantes + código; obtido (neste repo): instruções = 40 790 B, árvore do projeto também conta, ADRs = 405 027 B/110 ficheiros em ordem de include; o laço de `buildProjectContext` pára no 1.º ficheiro cortado → sobram poucos KB de ADR-0001… e **`src` nunca entra** no modelo; só `truncated` interno, sem aviso ao utilizador | factory-builder.ts:14-24,196,250; project-context.ts:131-160 | orçamento por secção (ex.: instruções ≤25 %, ADRs só os referidos/ordenados por relevância, resto fonte), ou subir `maxBytes` por tamanho; mostrar "contexto truncado: src omitido" na página da tarefa | verificado por tamanhos e leitura do laço (ordem do walk=suspeito; execução real não feita)

F-5.3 | menor | scheduler | Projeto com `maxActiveTasks` e fila maior | Esperado: tarefas além dos slots contadas/listadas como `no-slot`; obtido: `fresh.slice(0, slots)` descarta-as antes do `planBatch` (que é chamado com `slots:null`), por isso `of`/"3 of 5 fit" subestima a fila e `'no-slot'` nunca é produzido; a UI mock mostra `no-slot` mas o core nunca emite | scheduler.ts (~84, 97), api.ts:19 | passar slots ao `planBatch` ou acrescentar os restantes a `deferred` | verificado (código)

F-5.4 | menor | projeção | `remaining === null` (janela desconhecida: quota.remaining falha/`.catch(()=>null)`) | obtido: sem qualquer limite além de `maxActiveTasks` — arranca tudo, sem nota ao utilizador; e `sizeOf` com erro cai silenciosamente para `L` | scheduler.ts:52-53,~86 | nota em `evaluation.notes` "janela desconhecida: só o limite de tarefas ativas se aplica" | verificado (código) / comportamento real suspeito

F-5.5 | menor | projeção | `estimateFraction('XL',{XL:[1e-9,1e-9,1e-9]})` → 1e-9 | Esperado: nunca abaixo do valor inicial "while learning" (docstring) ou um piso; obtido: mediana crua, 3 amostras minúsculas (medição de quota defeituosa) fazem todas as XL "caberem" e esgotarem a janela. `mayContinue` só olha a reserva, não a projeção, por isso uma tarefa que ultrapassa o estimado só pára na reserva | projection.ts:27-36,86 | piso (ex. 25 % do default) e teto; teste | verificado

F-5.6 | menor | projeção | `reserveFraction` é o **máximo entre projetos** (scheduler.ts:66) — um projeto com 0.6 trava os outros; e `planBatch` aceita reserva negativa (só o schema o impede) | clarificar na UI ("a janela é global") ou reservar por projeto | verificado

F-5.7 | menor | escala/armazenamento | >2000 linhas não concluídas (queued/blocked/working) | a poda só apaga `promoted|merged` (store.ts:138-141): fila de cenário grande cresce sem limite; além disso cada `upsertTask` reescreve o ficheiro inteiro e o scheduler faz upsert de CADA tarefa adiada em CADA avaliação (O(n²) em escritas) | sugestão: só gravar se `reason`/`size` mudou; poda também de `blocked` antigos | suspeito (não medido)

F-5.8 | nit | UI | WorkView lista todas as linhas `queued` sem limite nem virtualização (WorkView.tsx:91); com centenas de tarefas/eventos não há paginação | cortar a N com "mostrar mais" | suspeito (só leitura)

## Melhorias
1. Estado/etapa explícito "demasiado grande" com 3 saídas: pedir ao utilizador que parta; propor decomposição por domínio (catalogue/ordering/fulfilment/logistics/billing do cenário) como sub-tarefas na fonte; ou aumentar o limite conscientemente. Hoje o cenário 5 acabaria em fila eterna ou, com janela vazia no histórico, em `checks-not-green` após 5 tentativas.
2. Mostrar na Work page a razão por tarefa adiada (`does-not-fit` vs `no-slot`) e a hora do reset, que o `Evaluation` já tem (`resetAt`).
3. Teste de propriedade para `planBatch` (soma das selecionadas ≤ orçamento; monotonia com o histórico).
4. ADR-0099/0100/0108 estão "Proposed": decidir a política para tarefa que nunca cabe (ADR-0099 só diz "waits for the reset").

## Não testado e porquê
- App Electron real, UI com centenas de eventos, `bench:*`, memória/scroll: não há API do bridge para semear centenas de tarefas/eventos sem fonte de tarefas real nem fornecedor falso; o custo excedia o orçamento. F-5.7/F-5.8 ficam como suspeitos.
- Aprendizagem por categorias de revisão e métricas do loop (ADR-0108), notas `project:<id>`: só lidas por cima; ficam a cargo dos testes `tests/edition-usage.test.ts`/`edition-factory.test.ts`.
- Quota real (janela a esgotar a meio da tarefa), merge-gate, PR, worktrees: fora do foco/protocolo desta sessão e sem modelo/rede.
- Qualidade do código gerado por modelo: não testável sem modelo real.
