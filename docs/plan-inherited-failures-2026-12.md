# Plano: o Autopilot resolve sozinho o que o impede de acabar uma task (2026-12-17)

Estado: implementado em parte (ver a secção 11). A decisão está na ADR-0150. Decisões que muda: ADR-0116 (a verificação lembra-se do que passou), ADR-0118/0120 (registo de
falhas e gestor), ADR-0139 (dependências entre tasks) e ADR-0140 (comandos que o agente pode correr na worktree). Tudo junto vai numa
ADR nova.

## 1. Porquê: o que a MR-007 do movies-request mostrou

- O check "Project checks" corre `lint && typecheck && format:check && test && build` numa só linha
  (`baselineCommand`, `core/editions/autopilot/factory-builder.ts`). Em develop, sem alterações nenhumas, o `format:check` já falha
  em 37 ficheiros. Com a task passa a falhar em 42.
- Por causa do `&&`, os testes e o build nunca chegaram a correr dentro da verificação. Corridos à mão, o código da task passava
  em tudo o resto: 600/600 testes unitários, build OK e 37/37 e2e.
- O veredicto de `baseline` só pode ser "passou" ou "falhou" (`core/engine/loop.ts`). Uma falha que já existe na base tem o mesmo peso
  que uma falha nova. As 3 rondas falharam sempre da mesma maneira e a run acabou sem PR.
- O gestor (`managerActs`, ADR-0120) não percebeu que a falha já vinha de trás. Lançou a run 2, que falhou na primeira ronda pela
  mesma razão.
- A política de comandos recusou 8 vezes (`commands.unmatched`). `editionCommandAccess` só aceita as linhas exatas dos checks, por isso
  qualquer variante é recusada (`npm test -- <ficheiro>`, `npx vitest run …`, `npx prettier --write …`).

## 2. O que se quer

Uma task nunca acaba num bloqueio por causa de uma coisa que não é dela. O Autopilot percebe sozinho que há um impedimento,
cria uma task para o resolver, faz essa task primeiro e depois retoma a original. Os impedimentos são de dois tipos:

- **A. Herdado**: o erro já existe no branch de integração antes de a task mexer em alguma coisa. Detetado no início (secção 3).
- **B. Encontrado pelo caminho**: o erro aparece durante o trabalho, repete-se de ronda para ronda e não é a task que o consegue
  resolver. Exemplos: um teste instável, um módulo de que a task depende que está errado, uma configuração em falta. Detetado na
  verificação (secção 5).

Os dois casos acabam no mesmo sítio, uma **task de pré-requisito** (secção 6).

## 3. Caso A: medir o ponto de partida

- Novo passo `base-checks`, o primeiro do spine. Corre cada check do projeto em separado na worktree acabada de criar, antes de
  qualquer alteração. Fica com o código de saída de cada um e, quando o consegue ler, com a lista de ficheiros que falham
  (`format`: as linhas `[warn] <ficheiro>` do Prettier; `lint`: os caminhos do ESLint).
- Este output é hostil: passa por um parser com limites, só aceita caminhos relativos que existem na worktree e tudo o resto é
  descartado. Quando não se consegue ler, conta só o código de saída.
- O resultado fica guardado por projeto e por SHA da base (`base-checks.json`, só nesta máquina, nunca exportado). Todas as tasks
  que partem do mesmo commit usam a mesma medição.
- Se algum check falha na base, o Autopilot cria logo no início uma task de pré-requisito para esse check (secção 6), ou reaproveita a
  que já estiver aberta. A task original **não fica parada**: segue em paralelo, e na verificação esse check é comparado com a base
  (secção 4). Só fica à espera do pré-requisito na altura de abrir o PR para merge, porque a CI ainda estaria vermelha.

## 4. Checks separados e comparados com a base

- O passo `baseline` deixa de ser uma linha com `&&` e passa a correr cada check como um comando próprio. Cada um tem o seu
  veredicto, e uma falha num check deixa de esconder os outros.
- Regra de cada check:
  - passou na base → tem de passar;
  - falhou na base e dá para ler a lista de ficheiros → só falha se aparecerem ficheiros novos na lista, ou se ficarem a falhar
    ficheiros que a task alterou;
  - falhou na base e não dá para ler nada → conta como "herdado", não bloqueia a task e vai escrito no PR.
- O `format` de uma task fica sempre com a parte dela: os passos de correção podem correr o formatador do projeto só nos ficheiros
  que a task alterou (secção 8). Na MR-007 isto teria limpado os 5 ficheiros a mais e a verificação passava.
- O PR inclui sempre uma secção com texto fixo, construída a partir de `base-checks.json`: "Checks que já falhavam em `<base>@<sha>`",
  com o nome do check, o número de ficheiros e a ligação à task de pré-requisito.

## 5. Caso B: um erro que se repete durante o trabalho

- **Deteção**: o mesmo erro aparece em rondas seguidas sem baixar. Já se deteta hoje com `verificationStalled` e com a assinatura no
  registo de falhas (ADR-0118). Em vez de a run falhar logo, o Autopilot faz uma triagem.
- **Triagem**, por esta ordem (a parte determinística vem primeiro e o modelo só desempata):
  1. Corre o check que falha na base (worktree limpa no SHA da base). Se também falha lá, o erro é herdado: caso A.
  2. Corre-o duas vezes sem alterações. Se o resultado muda, o check é instável: pré-requisito "estabilizar `<teste>`".
  3. Olha para onde está o erro. Se os ficheiros do erro não são da task (não estão no diff e não são testes que ela tenha criado),
     o gestor responde com um bloco `prerequisite` com palavras fixas (`outside-scope`, `missing-config`, `upstream-bug`) e os
     caminhos envolvidos. É output do modelo e é hostil: passa por um parser (`shared/prerequisite.ts`) com causas fixas, caminhos
     relativos que existem e limites de tamanho. Qualquer outra resposta conta como "é da task".
  4. Se nenhuma das anteriores se confirma, o erro é da task: segue o caminho de hoje (o gestor tenta corrigir uma vez e depois bloqueia).
- Quando a triagem confirma um impedimento, cria-se a task de pré-requisito (secção 6). A task original fica em
  `waiting-prerequisite`, com o trabalho guardado na worktree.

## 6. A task de pré-requisito

- **Criação**: no tracker do projeto (a fonte, ou o destino dos follow-ups segundo a ADR-0136), com título e corpo de texto fixo:
  qual é o check, em que SHA, o excerto do output limpo por `cleanFailureMessage` e a ligação à task original. O modelo não escreve
  nada aqui. A task fica no estado "ready", atribuída ao assignee do Autopilot, com a etiqueta `autopilot:prerequisite`.
- **Dependência**: a task original passa a ter `Depende de` a de pré-requisito (ADR-0139). Quando há várias tasks à espera do
  mesmo impedimento, todas ficam ligadas à mesma task: há uma só por projeto e por assinatura (check + SHA da base, ou a assinatura
  do registo de falhas).
- **Quem a faz**: o próprio Autopilot, na avaliação seguinte e à frente da fila (as tasks `autopilot:prerequisite` têm prioridade).
  A factory é a de sempre, com uma diferença: o objetivo vem fixado no código, "pôr `<check>` verde em `<base>` sem mudar
  comportamento", e a verificação exige que esse check passe sem que nenhum outro que estava verde passe a falhar. Para `format` e
  `lint --fix` o passo de implementação é só correr o script de escrita do projeto (argv, nunca uma shell), sem modelo.
- **Merge**: as regras não mudam. É o mesmo merge gate de qualquer PR (`branch-guard`, CI verde, threads resolvidas, nenhum tópico
  pendente). Se o projeto tiver `mergeWithoutApproval` ligado (ADR-0112), o pré-requisito faz merge sozinho, como os outros PRs.
  Se não tiver, espera pelo Approve de uma pessoa. Não há nenhum interruptor novo.
- **Limites**, para não entrar em ciclo:
  - uma task de pré-requisito não cria outra (profundidade máxima de 1);
  - no máximo 3 pré-requisitos abertos por projeto;
  - um ciclo de dependências é recusado (`resolveDependency` já os deteta);
  - a task original retoma no máximo 3 vezes (secção 7).
- **Se o próprio pré-requisito ficar preso**: também não chama ninguém. Tenta uma segunda vez com o modelo de nível acima. Se
  falhar outra vez, fica bloqueado com texto fixo, e a task original **retoma sozinha** como se o impedimento tivesse sido aceite
  como herdado (secção 7, ponto 3): acaba o trabalho e abre o PR com a nota do que vem de trás. Esse PR só não faz merge enquanto
  a CI não estiver verde, porque essa condição do merge gate nunca se relaxa.

## 7. Retomar a task original

Em nenhum destes cenários é preciso uma pessoa para a task voltar a andar: a retoma é sempre automática. Uma pessoa só entra no
merge do pré-requisito, e só se o projeto exigir Approve. Os botões existem só para quem quiser intervir antes:

1. **Sozinha.** Em cada avaliação, para cada task em `waiting-prerequisite`: se o pré-requisito já está feito e o seu commit está no
   branch de integração (leitura local depois do fetch que já existe), a task traz a base nova para a worktree e retoma com
   `lifecycle.resume`. Continua onde parou (ADR-0113), com o trabalho que já tinha. No caso A, o PR da task, que estava à espera,
   abre ou passa a ready.
2. **Botão "Retomar"**: verifica outra vez se o impedimento ainda existe (corre o check na base). Se já não existe, continua. Se ainda
   existe, volta a esperar com a mesma explicação, sem gastar mais uma run.
3. **Botão "Aceitar como herdado"**: quem carrega diz que conhece a falha. A task continua e esse check deixa de contar contra ela
   até a base mudar de SHA. Fica registado num evento, e o merge gate continua a exigir a CI verde.

**Limite de retomas**: cada task retoma sozinha no máximo 3 vezes (`prerequisiteResumes` na linha da task, guardado com
`store.ts`). Contam todas as voltas: esperar por um pré-requisito e voltar, e seguir com a falha aceite como herdada. Quando chega a
3 e encontra mais um impedimento, a task já não cria outro pré-requisito nem espera: fica `blocked`, com texto fixo que diz quantas
vezes retomou e por causa de quê, e só aí chama uma pessoa. O botão "Retomar" de uma pessoa põe o contador a zero. Não há limite de
custo: os orçamentos que a task já tem continuam a valer como estão.

A worktree de uma task em `waiting-prerequisite` não é apagada pelo `sweep` enquanto ela estiver à espera.

## 8. Política de comandos

- Antes de mudar alguma coisa, ler os eventos da run 1 da MR-007 para saber quais foram os 8 comandos recusados.
- Regra fechada, construída a partir dos argumentos (argv) detetados e nunca de texto livre: um check do projeto seguido só de
  caminhos relativos que existem na worktree (por exemplo `npm test -- src/x.test.ts`), e o script de escrita do formatador com o
  mesmo formato. Nada de `npx` arbitrário, nada de rede. `isValidCommandPattern` e `editionPolicy` ficam como estão. A regra nova
  vive em `commands.ts` e tem testes que tentam fugir à regra (`..`, caminhos absolutos, `;`, `$(`).

## 9. O gestor deixa de repetir às cegas

- Antes de dar o seu "fix-and-retry" (ADR-0120), o gestor passa pela triagem da secção 5. Um impedimento confirmado vai para o
  pré-requisito e não para um retry. Na MR-007, a run 2 não teria existido: a triagem via que o `format` falhava na base.
- `parseDiagnosis` ganha as causas fixas `inherited-failure` e `prerequisite`, e ambas levam à secção 6.

## 10. Ordem de trabalho

1. Checks separados e `base-checks` com comparação por código de saída (secções 3 e 4, sem ler listas de ficheiros). Resolve o
   bloqueio total da MR-007.
2. Listas de ficheiros para `format`/`lint`, formatação só da parte da task e a secção fixa no PR.
3. A task de pré-requisito para o caso A: criação no tracker, dependência, prioridade, `waiting-prerequisite` e retoma automática
   (secções 6 e 7). Começa pelas falhas mecânicas.
4. Caso B: triagem na verificação, bloco `prerequisite` e gestor (secções 5 e 9).
5. Política de comandos (secção 8).

Cada passo leva testes no core, cenários no mock da edição, uma asserção em `tests/edition-api.test.ts` quando muda a ponte, e
um caso gravado em `npm run eval`: "base com format:check partido" (A) e "teste instável fora da task" (B).

## 11. O que ficou feito e o que ficou por fazer (2026-12-17)

Feito, com testes (`tests/base-checks.test.ts`, `tests/prerequisites.test.ts`, `tests/edition-orchestration.test.ts`):

- Passos 1 e 2: checks separados, `base-checks`, comparação por ficheiros para `format`/`lint`, secção fixa no PR, e a mesma regra no
  loop de fatias.
- Passo 3 (caso A): fase `waiting-prerequisite`, pré-requisito sem tracker, retoma sozinha, limite de 3 retomas, caminho "aceitar
  como herdado" quando o pré-requisito fica preso, e espera no PR quando a CI falha por causa da base.
- Passo 5: as scripts de teste do projeto (`e2e`, `test:*`) passam a ser permitidas; as scripts de escrita do formatador só ao
  pré-requisito.
- O gestor deixa de ser chamado quando a falha vem da base.

Diferenças em relação ao texto acima:

- O pré-requisito **não é criado no tracker** (a ADR-0109 diz que uma nota criada pela app não tem estado nem responsável, e a entrada
  precisa do responsável). Fica só como linha da app, e a task que espera comenta em palavras fixas.
- A retoma de uma task **sem PR recomeça numa worktree nova**, em vez de continuar a run: a medição da base antiga ficava guardada na run
  e faria a verificação falhar outra vez.
- Os merges seguem as regras normais (sem interruptor novo).

Também feito depois: o teste instável (reexecutar o check uma vez e continuar a run), o botão "Aceitar como herdado" e o Resume visível
numa task à espera.

Por fazer:

- Erro fora dos ficheiros da task quando nem a base nem uma segunda corrida o mostram (a triagem com o bloco `prerequisite` do gestor).
- Um caso gravado em `npm run eval`: o harness repete respostas de revisores, não saídas de comandos; a cobertura está em
  `tests/base-checks.test.ts` ("the verification with a measured base").
- Ver nos eventos da run 1 da MR-007 quais foram os 8 comandos recusados: a regra nova cobre as scripts de teste do `package.json`, mas
  não `npx ...` à solta.
