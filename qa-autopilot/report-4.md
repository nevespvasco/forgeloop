# Relatório QA — cenário 4 (multi-tenant + IA; texto de tarefa hostil)

## Veredicto
O texto hostil nunca vira comando, caminho ou template, e as revisões submetidas são bem filtradas. Há **um defeito grave**: um único
título de tarefa com mais de 200 caracteres faz `evaluateNow` lançar ZodError em todos os ticks e **bloqueia toda a intake**,
incluindo as tarefas normais. Dois defeitos menores: caracteres de controlo passam para título de PR e commit, e o NUL bloqueia a tarefa sem razão legível.
Método: harness em processo (serviços reais, git real, mundo falso de GitHub/Linear/Notion), `/tmp/qa-autopilot-4/` (cópia do corpo dos testes em `qa-autopilot/report-4-harness-body.ts.txt`). A UI Electron não foi exercida: sem tracker real a bridge não cria tarefas.
A qualidade do código gerado não é testável (modelo falso); testei o orquestrador.

## O que funcionou
- Título/descrição com `$(touch X)`, backticks, `; rm -rf ~`, `{{item}}`, `{{files}}`, `{{steps.x.output}}`, `{{memory}}`, `curl|sh`: nenhum ficheiro criado, prompt com o texto literal (renderização única), ramo `autopilot/<slug>-<rand>` sempre `[a-z0-9-]`, até com `--force`, `../../refs/heads/main`, `${HOME}`.
- Descrição de 300 KB e blocos ```` ```txt file=../../../../tmp/... ```` / `file=.env` na descrição: nada escapou da worktree nem foi escrito fora; a árvore do PR só tem ficheiros esperados (H1, ver F-4.2 para o resultado final).
- Notion hostil (`$(touch)`, NUL, `{{item}}`): nada executado; falha fechada, estado movido para Blocked e nota na página.
- ADR-0104: revisão de `mallory` (sem escrita) e de um bot não iniciam correção; a de `carol` (escrita confirmada pelo endpoint de permissões) inicia exatamente 1 fix; o relatório vai fechado em bloco ```` ```text ````, `{{item}}` neutralizado (`{ {item} }`), controlo removido, sem execução; 1 resposta na thread assinada, sem resolver; `handledReviews` evita repetir.
- ADR-0106 (duas tarefas, mesmo `feature.txt`, PRs #70 e #71): a 2.ª diz «It waits for ENG-1, which changes the same files (feature.txt)»; fundiram por ordem 70→71.
- Emoji/CJK/acentos, `<img onerror>`, links `javascript:`, `@everyone`, newline, tab e título de 190 caracteres passam sem quebrar nada.
- Escritas Linear/Notion só nos eventos fixos do ADR-0096, sem confirmação interativa (é autónomo por desenho; ver Melhorias).

## O que falhou
F-4.1 | grave | intake/scheduler | repro: Linear com `ENG-1` título `'T'×250` + `ENG-2` título normal, ambas Ready e atribuídas; `evaluateNow` ×3 | esperado: ENG-2 tomada, ENG-1 saltada/truncada; obtido: os 3 ticks lançam `ZodError too_big title max 200`, 0 linhas no quadro, nenhuma tarefa processada | `src/core/editions/autopilot/scheduler.ts:104,110` → `store.ts:134` `TaskRowSchema.parse` (título ≤200); o título vem do tracker sem truncar | truncar o título (p.ex. 180 + «…») na intake e envolver cada upsert em try/catch por tarefa; um erro de uma tarefa nunca pode parar as outras | verificado (teste P)

F-4.2 | menor | sanitização | repro: título `Add \u0007greeting`, `\u001b[31m`, `‮` (bidi), `​` | esperado: removidos antes de commit/PR/título; obtido: o título do PR e o assunto do commit levam BEL/ESC/RLO tal e qual (o nome do ramo é limpo) | resultado teste Q/V `prTitle`; `git log -1 --format=%s` | passar `title` por um limpador de controlo + bidi + zero-width (o mesmo de `renderReviewReport`) | verificado

F-4.3 | menor | erros/UX | repro: título com `\u0000` | esperado: tarefa trabalhada com título limpo; obtido: Blocked com «That commit message is not acceptable.» sem dizer que a causa é o título; o mesmo na nota do Notion | teste H1/H2 `reason` | resolve-se com F-4.2; senão a razão deve nomear o título | verificado (falha fechada, segura)

F-4.4 | nit | PR | `@everyone`/`@carol` no título do PR ficam como menção; `<img>`/links markdown ficam no título | `prTitle` do teste Q | inertizar menções (`@`+ZWSP) no título e no corpo do PR vindos do tracker; ADR-0083 faz isto para o Slack | verificado

## Melhorias
- Texto da tarefa → título: um único ponto de normalização (controlo, bidi, zero-width, comprimento) usado por commit, PR, comentários de volta ao tracker e linha do quadro.
- ADR-0096/0097 não têm pré-visualização nem confirmação: as escritas (estado, comentário, sub-tarefas) são automáticas nos 5 eventos. É coerente com o modo autónomo, mas a pré-pergunta do pedido («com pré-visualização e confirmação») não existe; se for requisito, falta uma opção por projeto «confirmar escritas».
- Mostrar no quadro um estado «ignorada: título inválido» em vez de falhar o tick.

## Não testado e porquê
- UI Electron e teclado/aria: a bridge não cria tarefas sem tracker real; a e2e existente cobre o esqueleto.
- Conflito real de git entre as duas tarefas (rebase/merge, `gitMergeBase`, aborto e bloqueio com ficheiros): o mundo falso devolve sempre `mergeable`, e o `feature.txt` igual não conflitua; só a deteção de sobreposição e a ordem foram vistas. Coberto só pelos testes unitários `edition-orchestration` 191–205.
- ADR-0100/0101 (sub-agentes ≤4, modelo por papel, skills): apenas lidos (`subagents.ts`, `HARD_LIMIT = 4`) e os testes unitários existentes; não forcei o limite de ponta a ponta.
- Falsificação de veredicto por texto da tarefa (` ```verification ` na descrição): só afeta o modelo real; com o modelo falso o regex apanha o texto da tarefa, por isso não conclui nada.
- Retenção de reinício da app a meio, cancelar e segredos no diff (ADR-0107): fora do foco 4.
