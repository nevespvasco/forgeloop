# Relatório QA — Cenário 1 (Tasca do Zé, fácil, linha de base)

## Veredicto
Linha de base sólida: `npm run check` e o e2e do Autopilot passam e o caminho feliz (intake → PR → merge) corre ponta a ponta com adaptadores falsos.
Há uma falha **grave** de guarda: `createIntegrationBranch` não usa `isProdBranch` e deixa criar (e, com remote GitHub, fazer push de) ramos de produção por padrão ou alias.
A UI tem estados e aria razoáveis, mas só foi revista estaticamente; o primeiro uso tem fricção pequena.
Limite: sem modelo real, a qualidade do código gerado (Vue 3, `/tv`, polling de 60 s) não é testável; só o orquestrador.

## O que funcionou
- `npm run check`: typecheck e vitest verdes, 217 ficheiros e 2482 testes, 25,5 s de relógio. Sem falhas. Os únicos avisos são `fatal: no upstream configured for branch 'autopilot/x'` e `Switched to a new branch` (ruído de git dos testes, inofensivo). Log: `/tmp/qa-autopilot-1/check.log`.
- `xvfb-run -a node e2e/autopilot.mjs`: OK em 2,9 s, sem erros de página. Cobre bridge própria, estado vazio, defaults seguros, recusa de ligar autonomia sem setup, env só com nomes, criação do ramo `develop`, pausa/retoma, Usage e Settings. Log: `/tmp/qa-autopilot-1/e2e.log`.
- Caminho feliz com a tarefa do cenário (harness `tests/edition-scenarios.test.ts`, sonda temporária já apagada; Linear falso):
  - Um tick pega na tarefa (fase `working`).
  - O worktree sai de `develop` e o PR abre com base `develop` e head `autopilot/tz-1-tasca-do-ze-daily-menu-board-<id>`.
  - A evidência regista 3 verificações (`baseline`, `acceptance`, `ui`), todas `passed`, com risco `low`.
  - O merge-gate pede aprovação humana e só faz merge depois dela. Fase `merged` e worktree removido.
  - Tudo em 357 ms, com 5 chamadas ao modelo falso (0,9–1,2 KB cada). Para uma tarefa simples, o fluxo não tem passos desnecessários.
- Guardas "nada em produção":
  - `main`, `master` e `origin/main` como ramo de integração: recusados.
  - `main` com espaço no fim: recusado (há trim).
  - `prodBranches` vazio: recusado com mensagem clara.
  - PR retargetado para `main`: merge recusado (cenário E do repo).
  - `createIntegrationBranch('main')` e `('master')`: recusados.
- Mensagens de erro claras e acionáveis, como "Create it from your production branch to turn autonomy on".
- UI (leitura estática de `src/editions/autopilot/renderer/src`):
  - Os loading usam `role="status"` e os erros `role="alert"`. Há 20 usos de role/aria-live e `aria-label` nas listas.
  - Estados vazios existem em Work e Projects.
  - Há teclado (Enter para guardar a chave, `tabIndex` no grip).

## O que falhou
- F-1.1 | grave | guarda branch-guard / setup | No setup do projeto com `prodBranches=['main','master','release/*']`, chamar `window.autopilot.setup.createIntegrationBranch(id, 'release/1.0')`, ou `'refs/heads/main'`, ou `'origin/main'` | esperado: recusa "production branch", como para `'main'` | obtido: `CREATED` nos três casos. Com remote GitHub o código faz também `gitPush` desse nome (`services.ts:626`) | `src/core/editions/autopilot/services.ts:619` usa `config.prodBranches.includes(name)` (igualdade exata, sem wildcard, sem normalizar `refs/heads/`/`origin/`) em vez de `isProdBranch` / `assertNotProd` de `branch-guard.ts` | usar `assertNotProd(name, config, 'push')` (ou `isProdBranch`) e normalizar o nome. O `save` já recusa estes casos (`branchMatches` normaliza), por isso a criação é o elo fraco | verificado (sonda vitest com o harness do repo; saída `QA1 guard create release/1.0 => CREATED`)
- F-1.2 | menor | guarda / maiúsculas | `save({integrationBranch:'Main'})` com prod `['main']` | esperado: recusa ou aviso; obtido: só "does not exist yet", e `createIntegrationBranch('Main')` seria aceite (`includes` é sensível a maiúsculas). Em macOS (FS insensível) `Main` e `main` colidem | `branch-guard.ts:5` `branchMatches` compara exatamente | comparar sem maiúsculas ou recusar nomes que só diferem em maiúsculas de um ramo de produção | suspeito (só `save` verificado; o efeito em macOS não foi testado)
- F-1.3 | nit | UI / onboarding | Primeira abertura, ecrã Work | o estado vazio diz "Add a project in Projects, set where its tasks come from, and switch it on." mas `EmptyState` não leva um botão/atalho para Projects, nem um passo-a-passo (3 passos: adicionar, configurar origem, ligar) | `WorkView.tsx:58` | adicionar ação "Add a project" no `EmptyState` | verificado (leitura)
- F-1.4 | nit | testes/ruído | `npm run check` | imprime `fatal: no upstream configured…` de testes de git, o que parece falha a quem lê o log | log de `check` | redirecionar o stderr desses testes | verificado

## Melhorias
- Um único ponto de verdade para "é produção?": ao pesquisar `.prodBranches.includes(`, qualquer comparação direta deve passar por `isProdBranch`.
- Dar à tarefa grande (a app inteira do cenário) um aviso de tamanho ou decomposição. Neste teste o plano foi 1 tarefa → 1 PR. A decomposição de um épico em várias tarefas não foi exercitada.
- Mostrar no ecrã Work o tempo e custo estimados de uma tarefa simples (o e2e já tem Usage, mas vazio).

## Não testado e porquê
- Qualidade do código gerado, `/tv`, polling e critérios de aceitação do produto: sem modelo real.
- UI em runtime (teclado real, foco, contraste, mobile): só leitura estática e e2e existente, por orçamento. Não foi tirado screenshot.
- Reinício da app a meio de uma tarefa, cancelamento e limites: pertencem às outras sessões. O cenário H do repo cobre pausa/stop.
- Push real e GitHub: usados remotos locais e mundo falso. O efeito de F-1.1 com `gitPush` real é inferido do código, não executado.
- Tarefas hostis (injeção): só confirmei que o cenário K do repo existe e passa no `check`.
