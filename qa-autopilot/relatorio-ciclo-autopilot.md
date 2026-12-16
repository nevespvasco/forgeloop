# Forgeloop Autopilot: o ciclo completo de uma tarefa, do primeiro ao último passo

> Relatório lido do código no ramo `docs/readme-two-products` (15 dez 2026). Cada afirmação aponta para o ficheiro onde está.
> "For loop" foi interpretado como **o ciclo completo do Autopilot** (a factory que cada tarefa corre e tudo o que a rodeia).

---

## 0. Mapa geral

```
 Tracker (Linear / Notion / Obsidian)
        │  tarefa num estado "ready"
        ▼
 ┌──────────────── FASE A — Escolha (scheduler, a cada 60 s) ────────────────┐
 │ slots livres? → tamanho S/M/L/XL → cabe na janela? → é só conceito?       │
 └──────────────────────────────┬────────────────────────────────────────────┘
                                ▼
 ┌──────────────── FASE B — Preparação da run ───────────────────────────────┐
 │ fix factory + task factory → worktree no ramo de integração → .env → install│
 └──────────────────────────────┬────────────────────────────────────────────┘
                                ▼
 ┌──────────────── FASE C — A factory (motor de execução) ───────────────────┐
 │ 1 classify → [explore] → 2 implement  (ou slices + loop por fatias)       │
 │ → 3 loop de verificação (fixes, baseline, revisores…) → 4 pull request    │
 └──────────────────────────────┬────────────────────────────────────────────┘
                                ▼
 ┌──────────────── FASE D — Depois do PR (lifecycle, a cada 60 s) ───────────┐
 │ checks → fix runs → revisores → conflitos → reviews → merge gate → merge  │
 └──────────────────────────────┬────────────────────────────────────────────┘
                                ▼
 ┌──────────────── FASE E — Promoção (a cada 15 min, só leitura) ────────────┐
 │ chegou a produção? → move a tarefa para o último estado                   │
 └───────────────────────────────────────────────────────────────────────────┘
```

Estados internos de uma tarefa (`TaskPhase`, `src/editions/autopilot/shared/types.ts`):
`queued → working → waiting-checks ⇄ waiting-review → merged → promoted`, com `blocked` e `paused` como saídas laterais.

O motor é um único `tick` de 60 s (`services.ts:57, 555-565`): `reconcile` (PRs abertos) → `sweep` (limpar worktrees) → `scheduler.evaluate` (novas tarefas) → de 15 em 15 min, a verificação de promoção. Se o *kill switch* estiver em pausa, o tick não faz nada. Sempre que uma tarefa termina, há uma avaliação extra imediata (`afterTerminal`).

---

## FASE A — Como uma tarefa é escolhida (`src/core/editions/autopilot/scheduler.ts`)

### A1. Condições para olhar para um projeto
1. A autonomia não está em pausa (`paused()`), senão: nota "Autonomy is paused" e nada arranca.
2. `config.enabled` do projeto está ligado.
3. Há **slots livres**: `maxActiveTasks − (tarefas em working + waiting-checks)`. Por omissão `maxActiveTasks = 1`. `null` = sem limite. Tarefas em `waiting-review` **não** ocupam slot.
4. A fonte responde. Se falhar, é uma nota e passa ao projeto seguinte.

### A2. Ler as tarefas prontas
- **Linear**: estados em `readyStates`, opcionalmente filtrado por `teamKey`.
- **Notion**: páginas atribuídas (`assigneeProperty`/`assigneeUserId`) com estado em `readyStates`.
- **Obsidian**: notas numa pasta do vault com `statusField` num estado pronto (e o assignee obrigatório).
- O título é limpo (`cleanTitle`): sem caracteres de controlo, bidi ou zero-width, e no máximo 200 caracteres.
- Só são candidatas as tarefas **novas** ou em `queued`. As que passam do número de slots ficam para depois ("N ready tasks wait for a free slot").

### A3. Tamanho (S / M / L / XL)
- Se a tarefa já tem tamanho guardado (ou foi definido à mão na página da tarefa), usa-o.
- Senão, e só se o TypeSafe estiver ligado e com chave, faz uma pergunta *Score* com 4 critérios: <0,5 = S, <1,5 = M, <2,5 = L, resto = XL (`services.ts:61, 242-251`).
- Se o TypeSafe estiver desligado, é **L**. Se falhar, é **L** com uma nota a dizer que o tamanho pode ser corrigido à mão.

### A4. Cabe na janela de allowance? (`projection.ts: planBatch`)
- Os candidatos de todos os projetos são ordenados **em round-robin** (um de cada projeto à vez).
- Orçamento = `restante da janela − reserveFraction` (por omissão 0,2, reservado para fixes de PRs já abertos).
- Custo estimado de cada tarefa = histórico do tamanho × fator de segurança.
- Resultados possíveis:
  - **cabe** → arranca;
  - **does-not-fit** → fica `queued` com "Waiting for room in the allowance window." (uma tarefa grande pode ser saltada para caber uma pequena atrás dela);
  - **too-big** (maior que uma janela inteira menos a reserva) → `blocked`: "split it into smaller tasks, then resume it".
- Janela desconhecida (`null`) → só o limite de slots trava.

### A5. A tarefa é só um conceito? (`scope.ts`)
Antes de gastar um token, o texto (título + descrição) é comparado com padrões PT/EN como "apenas conceptual", "apenas teórico", "design only", "no code", "não implementar"…
- Se der *match* (e a tarefa não tiver a label `autopilot:scope-confirmed`, nem já tiver sido perguntada), a tarefa fica **blocked com uma pergunta**: "Edit the task to say what to build… then press Resume".
- Pergunta **uma só vez** (`scopeAsked`). Depois do Resume, avança como está escrita.

### A6. Arranque
1. Linha da tarefa → `working`, com `usedAtStart` (leitura da janela, para medir o custo no fim).
2. Move a tarefa no tracker para o estado **taken**, só se ainda estiver num estado pronto (`mayMove`: se uma pessoa a mexeu, a pessoa ganha).
3. `runs.start(...)`. Se falhar (sem worktree folder, sem ramo de integração, etc.) → **blocked** com a razão.

---

## FASE B — Preparação da run (`services.ts:280-297`, `88-107`)

1. **Comandos do projeto** detetados nos ficheiros (`detectCommands`): install, lint, typecheck, test, build.
2. **Skills**: as do projeto já confiadas (hash revisto), mais as dos repositórios permitidos (`skillRepos`, `owner/repo@<commit>`), que passaram o scan (no máximo 8 na factory).
3. **Run the app**: se o projeto tiver comando web (URL loopback) ou config Android/iOS, prepara um passo de captura de UI.
4. **Fix factory primeiro** (`buildFixFactory`), para o PR já saber que factory corrige os checks.
5. **Task factory** (`buildTaskFactory`), com `budgetAllows = restante ≥ 0,4`.
6. Se o ticket tiver a label exata `autopilot:allow-protected-files`, esta factory pode mexer em ficheiros protegidos (ADR-0126).
7. Arranca a run com:
   - trigger `autopilot` (conta como **não atendida**);
   - `input = "<ID>: <título>"`;
   - `origin` = referência do ticket (dá o `{{item}}`);
   - `requestId` com o número da tentativa.

**Antes do primeiro passo:**
- **Worktree** criada a partir de `integrationBranch` (por omissão `develop`), no ramo `autopilot/<id>-<slug>-<run>` (`branchNameFor`). Nada toca em produção: `branch-guard.ts`.
- **`.env` da worktree** (ADR-0098):
  - copiado do projeto com permissões `0600` e git-ignored;
  - valores que apontam para `prodHosts` são filtrados, salvo as chaves em `prodKeyExceptions`;
  - `envOverrides` vêm do cofre de segredos.
  - **Chaves em falta → a run falha** ("Missing environment keys: …").
- **Install** do projeto (argv, sem shell, 15 min). Código ≠ 0 → a run falha.
- **Política congelada** na run (`editionPolicy`):

| Campo | Valor | Efeito |
|---|---|---|
| `trustCommands` | true | comandos e device steps não pedem aprovação |
| `unattendedCommandAccess` | true | o agente pode editar o projeto sem pessoa |
| `budget.onExceed` | `warn` | nunca pára por orçamento; **e desliga o limite de tempo por passo** (ADR-0125) |
| `notify` | 1 M tokens / 15 min | avisos `run.notice`, nunca uma paragem |
| `gates.pullRequest` | `auto-when-checks-pass` | o PR abre-se sozinho se os checks do projeto passarem |
| `gates.checks` | os comandos do projeto (máx. 20) ou `true` | o que corre antes de abrir o PR |
| `gates.push` | `auto` | usado no push das fix runs |
| `unattended.whenNobody` | `deny` | qualquer "perguntar" vira "recusar" |

A única coisa que pode parar a run por custo são os **limites diários** da app.

---

## FASE C — A factory, passo a passo

### C0. Variáveis que os prompts usam

| Variável | Conteúdo |
|---|---|
| `{{item}}` | Texto completo do ticket (título, labels, descrição, comentários), **fechado entre linhas-marcador** com um tag SHA-256 do próprio texto (ADR-0123). É texto hostil e nunca vira comando. |
| `{{input}}` | `"<ID>: <título>"` (numa fix run, o relatório dos checks que falharam) |
| `{{files}}` | Contexto do projeto (até 120 KB): `AGENTS.md`, `CLAUDE.md`, `CONTEXT.md`, `src`, e `docs/adr` se o tema for arquitetura/api/dados. Relido em cada volta do loop. |
| `{{memory}}` | Notas da equipa para o projeto |
| `{{diff}}` | `git diff` da worktree |
| `{{steps.X.output}}` | Saída do passo X. Fica vazia enquanto X não correu com sucesso. |

### C1. Forma da factory por tamanho

| Tamanho | Passos |
|---|---|
| **S** | classify → implement → verify (máx. **2** voltas) → pr |
| **M** | classify → implement → verify (máx. **3**) → pr |
| **L** | classify → [explore: 1 leitor] → slices → loop *build* (≤6) → verify (máx. **3**) → pr |
| **XL** | classify → [explore: até `maxSubagents` leitores, teto 4] → slices → loop *build* (≤6) → verify (máx. **4**) → pr |

O *explore* só existe em L/XL **e** quando `budgetAllows` (≥ 40 % da janela livre). Por omissão `maxSubagents = 2`.

Modelo por papel (ADR-0100, `subagents.ts`):

| Tier | Passos |
|---|---|
| fast | classify, leitores, revisões ui/data/api/performance/dependencies |
| balanced | slices, fixes, acceptance, design |
| strong | implement, slice, review (código), security, architecture |

---

### Passo 1 — `classify` "Choose the checks" (plan, tier fast)

- **O que o modelo faz:** lê `{{item}}` e diz que categorias extra a tarefa pede (security, ui, data, api, performance, dependencies, architecture, design). Acaba com um bloco ` ```verification-plan ` com um array JSON.
- **O que o motor faz** (`engine/steps.ts:91-96`, `shared/verification.ts`):
  - lê o **último bloco fechado** `verification-plan`;
  - aceita só as 11 categorias conhecidas (máx. 40, sem duplicados);
  - um bloco em falta ou inválido dá `[]`, sem erro.
- **Por omissão `modelChecks = false`**: a factory põe `classifyKeeps: []`, por isso **as categorias do modelo são todas descartadas**. O passo corre na mesma, e o seu texto chega ao implement como "Checks chosen", mas não decide verificações.
- **De onde vem então o plano de verificação** (só cresce, nunca encolhe):
  1. `baseline`: sempre.
  2. **Regras de palavras** no texto da tarefa (`classifyByRules`, primeiros 20 k caracteres).
  3. **Regras de caminhos** nos ficheiros alterados, recalculadas no início de cada volta de verificação (fonte `diff`).
  4. `acceptance` se a tarefa tem texto.
  5. `review` (código) se algum ficheiro alterado não é documentação.
  6. Com `modelChecks = true`: também as categorias do modelo.
- O plano é **congelado na run** (`RunVerification`) e herdado por resumes e fix runs (estas sem `acceptance`).

### Passo 1b — `explore` "Read the project in parallel" (só L/XL com orçamento)

- Grupo `parallel` de leitores read-only (tier fast), cada um com um foco:
  1. o código que a tarefa toca;
  2. testes e convenções;
  3. docs/decisões/contratos;
  4. quem depende do que vai mudar.
- Cada leitor responde em ≤ 20 linhas, "sem adivinhar".
- Correm ao mesmo tempo. A primeira falha cancela os irmãos (e falha a run).
- A saída (`### Reader N` …) entra no implement como "Notes from the readers".

### Passo 2 (S/M) — `implement` "Implement the task" (generate, tier strong)

- Prompt: `{{files}}`, `{{memory}}`, `{{item}}`, checks escolhidos, e a regra "Implement exactly what the task asks, with tests for new behaviour, and nothing else", mais a regra de propor ficheiros.
- **Os ficheiros propostos são escritos logo na worktree** (`applyProposals`, `services.ts:134-147`):
  - só em runs `autopilot` numa worktree;
  - pelo escritor confinado (caminho relativo, realpath dentro da raiz, teto de tamanho);
  - um bloco que **não fechou** (resposta cortada) é **recusado** e fica numa nota `file-notes` para o passo seguinte voltar a propor (ADR-0114).
- Um agente CLI que edita ficheiros por si não propõe nada aqui: edita diretamente.
- `reportFollowUps: true`: o que o modelo achar que é trabalho separado fica como *follow-up* (ver D9).

### Passo 2 (L/XL) — `slices` + loop `build` (ADR-0117)

1. **`slices` "Cut the task into slices"** (plan, balanced): divide a tarefa em **2 a 6 fatias** numeradas. Cada fatia tem título, o que entrega e como se sabe que está feita, e só pode usar fatias anteriores.
2. **Loop `build` "Build slice by slice"** (máx. 6 passagens, `stopWhen: SLICES-COMPLETE`). Em cada passagem:
   - **`slice` "Build the next slice"** (generate, strong). Recebe a lista de fatias, as notas da passagem anterior ("Done so far:") e a saída dos testes da passagem anterior.
     - Regra: primeiro corrige testes falhados, depois faz **só a próxima fatia**.
     - Quando tudo está feito e os testes passam, escreve `SLICES-COMPLETE` sozinho numa linha.
   - **`slice-check` "Project checks for this slice"** (command): os comandos do projeto (lint/typecheck/test/build unidos com `&&`), `allowFailure`, 900 s. Um teste falhado **não** pára nada: só alimenta a passagem seguinte.
3. **Paragem:** quando alguma saída da passagem contém o texto `SLICES-COMPLETE` (substring, sem maiúsculas/minúsculas).
4. Se chegar às 6 passagens sem o marcador, o loop **termina com sucesso** (`limit`) e a run segue para a verificação, que apanhará o que faltar.

---

### Passo 3 — `verify` "Verify until everything passes" (loop verificado)

Máximo de voltas: S = 2, M/L = 3, XL = 4 (+1 volta bónus de confirmação, uma vez).

**No início de cada volta** (`engine/loop.ts`):
- limpa caches de ficheiros;
- recalcula as categorias pelos caminhos alterados;
- se o plano tiver uma categoria sem passo correspondente, a run falha ("this factory has no check for…").

**Antes de cada passo de verificação** (`leaf.ts:111-118`): o *guard* de ficheiros protegidos (ADR-0126) **repõe** ao estado do ramo de integração as alterações a:
- ficheiros de instruções para agentes (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.cursor/`…);
- configuração de CI (`.github/workflows/`, `.gitlab-ci.yml`…);
- lockfiles.

Os ficheiros novos desses tipos são apagados. Não acontece se a tarefa tiver a label `autopilot:allow-protected-files`.

**Filhos do loop, por ordem:**

| # | id | Título | Tipo | Quando corre / regras |
|---|---|---|---|---|
| 1 | `fixes` | Fix what the last round found | refine, balanced | Sempre, exceto na volta de confirmação. Na 1.ª volta responde "Nothing to fix yet." (a não ser que haja `file-notes` a repropor). Nas seguintes recebe `{{diff}}` e **todas as findings** da volta anterior, e corrige com a mínima mudança, "never weaken or delete a test". |
| 2 | `baseline` | Project checks | command | **Sempre**, mesmo quando já passou. Comandos do projeto com `&&` (só tokens seguros; sem comandos = `true`), 900 s. **Passa só se a última linha for `exit code: 0`**. Um timeout conta como falha. |
| 3 | `acceptance` | Task coverage | review, balanced, revisor independente | Se a tarefa tem texto. Vê a tarefa, o diff (120 KB) e a saída dos testes, **nunca** o raciocínio de quem escreveu. Requisito a requisito: feito ou não. `extras` (o que foi feito a mais) só avisam e nunca falham. |
| 4 | `review` | Code review | review, strong, revisor independente | Se mudou código. **Só corre se `acceptance` passou nesta volta** (ou está memorizada). Senão é saltado com "Waits for the task coverage", e isso **conta como falha** nessa volta. Procura bugs, casos não tratados, erros engolidos, testes que passariam sempre. Sem estilo. |
| 5 | `security` | Security review | review, strong | Se a categoria está no plano. Injeção, input inseguro, segredos, autorização, acesso a ficheiros/processos. |
| 6 | `ui` | UI review | review, fast | Se no plano. Layout, estados de loading/vazio/erro, teclado, labels, contraste. |
| 7 | `data` | Stored data review | review, fast | Se no plano. Dados antigos ainda carregam; mudanças aditivas ou migradas. |
| 8 | `api` | Public contract review | review, fast | Se no plano. Compatibilidade de APIs, IPC, flags, formatos. |
| 9 | `performance` | Performance review | review, fast | Se no plano. |
| 10 | `dependencies` | Dependency review | review, fast | Se no plano. Necessário, mantido, licença, advisories. |
| 11 | `architecture` | Architecture review | review, strong | Se no plano. Camadas, ADRs, acoplamento. |
| 12 | `design` | Design review | review, balanced | Se no plano. Consistência com o design system. |
| 13 | `ui-run` | Run the app and capture it | device | Só se existir config "run the app" **e** `ui` no plano. Arranca o servidor (loopback, recusa reutilizar um que já estava a correr), espera até 90 s, tira screenshot ao fim de 3 s (e Android/iOS se configurados). Termina = passa. Falha = falha de `ui` nessa volta. O servidor pára com a run. |

**Como cada revisor dá o veredito:**
- Cada revisor termina com um bloco ` ```verification ` e JSON `{"category":…, "verdict":"pass"|"fail", "findings":[…]}`.
- Regras dos prompts:
  - só findings **bloqueantes**: algo que torna a mudança errada ou quebra uma regra registada (ADR, teste, convenção). Estilo e gosto ficam no texto e não falham;
  - não repetir uma finding já corrigida;
  - o diff pode vir cortado: **abrir o ficheiro na pasta antes de dizer que falta** (ADR-0115). Os revisores só leem e nunca alteram.
- Um passo "não necessário" (categoria fora do plano) é ignorado no resultado.

**O fim de cada volta** (`loop.ts:140-210`):

1. Emite `verification.round` com o resultado por categoria. É isto que depois vira a *evidence* do commit.
2. **Algum revisor sem resposta utilizável** (bloco em falta, JSON mau, categoria errada) → **a run falha logo**: "Verification could not be judged…" (ADR-0122). Não há fix nem mais voltas, porque mandar corrigir código com base em nada só estraga.
3. **Tudo passou nesta volta:**
   - se algumas categorias só passaram "de memória" → faz **uma volta de confirmação**: corre todos os revisores outra vez e salta o `fixes` (se faltar uma volta, ganha +1, uma única vez);
   - senão → **verificado**: o loop acaba e segue para o PR.
4. **Algo falhou:**
   - **Estagnação** (ADR-0116): nas últimas 3 voltas, o número de categorias a falhar nunca desceu face à primeira e uma categoria falhou nas 3 → a run falha ("…did not go down, so the loop stopped after N rounds"). Na prática S (2 voltas) nunca estagna; M/L só na 3.ª volta.
   - **Deriva para documentos** (ADR-0128): 4 voltas seguidas com falhas em que o `fixes` só propôs ficheiros de documentação → a run falha ("A task that asks for a concept or a design is being checked like code…"). Na prática só é atingível em XL.
   - Senão: as categorias que passaram (exceto `baseline`) são **memorizadas** e saltadas nas voltas seguintes ("Passed in round N…") até à confirmação final. As que falharam correm de novo. Próxima volta.
5. **Voltas esgotadas** → a run falha: "Verification did not pass: X, Y still failing after N rounds." (o `review` aparece como "not reached" se `acceptance` também falhava).

O motor **nunca pausa** para perguntar numa verificação. Todos os desfechos maus são `failed`, e é a edição que decide o que fazer (FASE D, "falha da run").

---

### Passo 4 — `pr` "Open the pull request" (pull-request, sem modelo)

1. **Plano do PR** (`core/integrations/pull-request.ts`):
   - título = título do ticket (menções `@` neutralizadas);
   - corpo = saída do último passo que correu, mais "Added beyond the task" (os `extras` da acceptance), "Left for later" e um rodapé;
   - repo do ticket ou do remote; base = ramo de integração; head = ramo da worktree; `draft: false`.
   - Se não há nada mudado → falha ("nothing to open a PR for").
2. **Gate obrigatório** (um passo de PR pede sempre aprovação; aqui a política responde):
   - corre os `gates.checks` (comandos do projeto, cada um como argv sem shell, 10 min cada);
   - **todos com código 0** → permitido;
   - algum falha → "perguntar", que sem ninguém vira **recusar**, e a run **falha** ("Stopped by the autonomy policy… at Open the pull request").
3. **Abrir:**
   - volta a verificar a impressão digital dos ficheiros (se a pasta mudou desde o plano, recusa);
   - faz commit dos ficheiros pendentes com o título como mensagem;
   - faz `git push` e cria o PR (ou encontra o existente).
4. **`afterOpen`**: segue os checks (`follow: true`) com `autoFix: false` e a fix factory associada. Quem lança fixes é o lifecycle da edição, com o limite do projeto.
5. Eventos `git.committed`, `git.pushed`, `pr.opened`.

---

## FASE D — Depois do PR (`src/core/editions/autopilot/lifecycle.ts`)

### D1. PR aberto (`onPullRequestOpened` + listener em `services.ts:524-535`)
- Tarefa → `waiting-checks`. Comentário no ticket "Opened a pull request: URL" (Obsidian nunca recebe comentários).
- Ticket movido para **pr-opened** (se ainda estiver em *taken*).
- **Screenshots** da run vão para o ramo órfão `autopilot/screenshots` e para a descrição do PR, com links fixados a um commit.
- **Evidence do commit** (ADR-0105):
  - **scan offline de segredos** no diff contra o ramo de integração (ADR-0107). Um possível segredo **falha a categoria security** nesse commit, diga o revisor o que disser; um diff ilegível = "scan incompleto" (dúvida);
  - passed/failed por categoria a partir da última volta de verificação;
  - *risk band* calculada por categorias e caminhos;
  - tudo guardado na tarefa e publicado numa secção da descrição do PR.

### D2. Run terminou (`onRunFinished`)
- **Cancelada** → `paused`.
- **Falhou** → razão legível (linha do motor + "Why:" explicado a partir do que a run registou). Depois:
  - se `managerActs` está ligado (por omissão **não**), ainda não houve nenhuma correção do manager nesta tarefa e é a run principal → o **manager** diagnostica (causa e ação são palavras fixas);
    - se a ação for `fix-and-retry`, **retoma a run uma vez** com o fix (ADR-0120) e comenta no ticket;
    - qualquer outra resposta → **blocked** com a leitura do manager;
  - senão → **blocked**.
- **Sucesso:**
  - os **follow-ups** que o modelo propôs (máx. 5) viram tarefas novas no tracker, com "Found while working on X";
  - se não há PR → **blocked** ("The run finished without opening a pull request").

### D3. A cada minuto: `checkPullRequest` (tarefas em `waiting-checks`/`waiting-review`)

Por ordem:

1. **PR merged** (por alguém) → `merged()`. **PR fechado** → blocked.
2. **Checks pendentes** → espera. Se estiverem pendentes há **6 h** → blocked ("cancelled, or waiting for a runner that is not there").
3. **Checks falhados:**
   - uma fix run ainda a correr → espera;
   - a fix run falhou ou foi cancelada e o head não mudou → blocked;
   - a fix run terminou bem há menos de 5 min e o push ainda não chegou → espera;
   - a fix run terminou bem mas **o head não mudou** → blocked ("checks that only run on GitHub, which the local checks cannot reproduce");
   - `fixAttempts ≥ maxFixAttempts` (por omissão **5**) → blocked "Checks were still failing after N fix attempts";
   - senão → regista o padrão de falha (para *learned skills*, se ligadas) e **lança uma fix run de checks** (D4).
4. **Checks verdes** (ou inexistentes):
   - na primeira vez pede revisores (`reviewers`), tarefa → `waiting-review`, ticket → pr-opened;
   - fix run a correr → nada se decide.
5. **Conflito com o ramo de integração** (ADR-0106):
   - tentativas esgotadas → blocked;
   - faz **merge (não rebase)** do ramo de integração na worktree:
     - conflito real → blocked com a lista de ficheiros ("Resolve it by hand, then resume");
     - merge feito → **fix run de tipo `merge`** (volta a verificar tudo, e o push é o merge commit);
     - erro de rede → tenta de novo (até 10 seguidos, depois blocked);
     - nada para trazer e o GitHub continua a dizer que há conflito → conta uma tentativa e pede intervenção manual.
6. **Review submetida que pede trabalho** (ADR-0104):
   - conta se é de uma pessoa (não bot), `CHANGES_REQUESTED` ou com comentários inline, ainda não tratada, de um revisor pedido ou de alguém com permissão de escrita;
   - → **fix run de review** (conta como tentativa). Tentativas esgotadas → blocked.
7. **O head mudou entre ler checks e ler a review** → volta a `waiting-checks`.
8. **PR mais antigo do mesmo projeto que toca nos mesmos ficheiros** → este espera por ele.
9. **Merge gate barato** (`decideMerge`, sem TypeSafe). Recusa se:
   - a base é um ramo de produção, ou não é o ramo de integração;
   - é draft;
   - os checks não são `success` (a falta de checks também é "não");
   - há conflito, ou o GitHub ainda não sabe se é mergeável;
   - um revisor pediu alterações;
   - **ninguém aprovou o último commit** (exceto com `mergeWithoutApproval`, ADR-0112);
   - há threads por resolver;
   - **não há evidence do último commit**, ou alguma categoria falhou nele, ou uma `gateRule` de caminho não passou (com `requireEvidence`, ligado por omissão, ou sempre em modo solo);
   - espera por outro PR (ponto 8).
10. **Comentários ainda pendentes?** Só se tudo o resto passou: o TypeSafe avalia cada comentário (≥ 0,65 pendente, ≤ 0,25 resolvido, no meio = dúvida). **Qualquer comentário que não esteja "clear" bloqueia o merge.** Sem TypeSafe, todos ficam em dúvida → o merge espera por uma pessoa.
11. **Merge** no ramo de integração (re-verificado por `assertMergeAllowed`). Em modo solo, uma recusa do GitHub (regra de branch que pede review) é explicada em palavras.

### D4. As fix runs (`buildFixFactory`, `finishFix`)
- **Três tipos:** `checks` (relatório limpo dos checks falhados), `review` (relatório da review, texto neutralizado) e `merge` (o ramo de integração entrou: "verifica que ainda funciona").
- **Correm na worktree da run original**, com o plano de verificação herdado sem `acceptance`.
- **Factory:**
  1. `fix` "Fix the failing checks" (refine, strong): a mínima mudança, sem enfraquecer testes;
  2. o mesmo loop de verificação (baseline + revisores do plano + ui-run), **máx. 3 voltas**.
- **No fim, com sucesso:**
  - sem ficheiros pendentes e não é `merge` → nada;
  - se toca em **CI workflow/config, lockfile, `.env`, ou nos scripts de um `package.json`** → **retém para uma pessoa**: publica o diff num comentário no PR. Uma fix de checks/merge → blocked; uma fix de review → só a razão;
  - senão → commit ("Fix failing checks (ID)" / "Address review comments (ID)" / "Adjust after merging the integration branch (ID)"), push, resposta na thread da review com o SHA e nova evidence do commit.
- **Contadores:** todas as fixes partilham `fixAttempts` (limite `maxFixAttempts`). Três falhas seguidas a *arrancar* uma fix → blocked.

### D5. `merged()`
- Mede o custo (`used − usedAtStart`), que alimenta o histórico usado no `planBatch`.
- Tarefa → `merged` com o SHA do merge commit.
- Ticket → **merged-integration**. Comentário: "Merged into `develop`… promoting it further is up to you."
- **Remove a worktree.** Liberta o slot e há uma nova avaliação imediata.

---

## FASE E — Promoção (`promotion-check.ts`, a cada 15 min)
- Só se `promotion` não for `none`. Lê produção (deployment de um ambiente, última release, ou head de um ramo). **Nunca escreve em produção.**
- Para cada tarefa `merged` (máx. 50): se produção está à frente ou igual ao merge commit, ou um commit em produção menciona o ID da tarefa → tarefa `promoted`, ticket → **promoted**.
- Usa um cursor para não reler quando produção não mexeu.

---

## Controlo humano em qualquer altura

| Ação | Efeito |
|---|---|
| **Stop** | Cancela run e fix run → `paused`, com comentário no ticket. |
| **Steer** (escrever à tarefa) | Em `working`, a mensagem entra na run em curso. Em `paused`/`blocked`, retoma com essa mensagem. |
| **Resume** com PR | Volta a pôr o PR "ready" (o block tinha-o posto em draft), `waiting-checks`, contadores de fix a zero. |
| **Resume** sem PR, com run e worktree | **Continua onde parou** (ADR-0113): passos acabados reaproveitados, loops retomam na 1.ª volta inacabada com o número total de voltas outra vez (memória e estagnação recomeçam). Avisa se a mesma falha se repete. Ticket → taken. |
| **Resume** sem run/worktree | Volta para `queued` com nova tentativa (novo request id) e o ticket regressa a *ready*. Começa do zero. |
| **Set size** | Fixa o tamanho usado pelo scheduler. |
| **Mover o ticket à mão** | O agente deixa de o mover (`mayMove`): a pessoa tem a última palavra. |

**O que faz um `block()`:** cancela runs, guarda a razão (≤ 500 caracteres), **põe o PR em draft**, move o ticket para **blocked**, comenta "Blocked: … The work stays in a draft pull request." e liberta o slot. Uma worktree bloqueada fica **7 dias** e depois é removida (`sweep`).

**Recuperação:** se uma tarefa está em `working` mas a run já acabou sem o evento ter chegado (app fechada), passados 2 min o fim é lido da própria run. Uma run desaparecida → blocked.

---

## Todas as razões de bloqueio, num só sítio

| Onde | Razão |
|---|---|
| Scheduler | tarefa maior que uma janela inteira; tarefa só conceptual (pergunta); a run não arrancou |
| Preparação | chaves `.env` em falta; install falhou; projeto sem worktree folder |
| Factory | revisor sem resposta; estagnação; deriva para docs; voltas esgotadas; checks do gate do PR falharam; nada para PR; fatia/leitor/modelo com erro; limites diários |
| Run OK | terminou sem PR |
| PR | fechado sem merge; checks pendentes 6 h; fix sem mudar o head; fix falhada com o head igual; tentativas de fix esgotadas; 3 falhas a arrancar uma fix; conflito real; 10 erros a trazer o ramo; fix retida (CI/lockfile/.env/scripts) |

**Não bloqueiam, ficam à espera** (`waiting-review` com razão): falta de aprovação, threads abertas, comentários em dúvida, evidence em falta, PR mais antigo a tocar nos mesmos ficheiros, GitHub a recusar o merge.

---

## Definições do projeto que mudam o percurso (`types.ts: defaultProjectConfig`)

| Definição | Omissão | Efeito |
|---|---|---|
| `enabled` | false | o projeto entra no scheduler |
| `readyStates` / `stateMap` | — | que estados são "pronto" e para onde o ticket vai em cada evento (sem nome = não move) |
| `integrationBranch` | develop | base das worktrees, alvo de PR e merge |
| `prodBranches` | main, master, production, prod | nunca são alvo |
| `maxActiveTasks` | 1 | slots |
| `reserveFraction` | 0,2 | janela reservada a fixes |
| `maxSubagents` | 2 | leitores paralelos em XL |
| `maxFixAttempts` | 5 | fixes antes de bloquear |
| `modelChecks` | false | o classify decide categorias? |
| `requireEvidence` | true | o merge exige registo dos checks no último commit |
| `gateRules` | [] | "se tocar em X, a categoria Y tem de ter passado" |
| `mergeWithoutApproval` | false | modo solo: sem Approve, mas a evidence fica obrigatória |
| `managerActs` | false | o manager tenta 1 correção antes de bloquear |
| `learnSkills` | false | padrões repetidos em 3 tarefas → PR com uma skill |
| `notify` | 1 M tokens / 15 min | avisos de consumo |
| `reviewers` | — | quem é pedido no PR (e quem pode lançar fixes de review) |
| `promotion` | none | sinal de produção |
| `prodHosts`, `envOverrides`, `prodKeyExceptions` | — | `.env` da worktree |
| Labels do ticket | — | `autopilot:scope-confirmed` (não pergunta conceito), `autopilot:allow-protected-files` (não repõe ficheiros protegidos) |

---

## Observações encontradas durante a leitura (a confirmar)

1. **Diff possivelmente desatualizado dentro de uma volta.**
   - O `fixes` lê `{{diff}}` primeiro, e o diff fica em cache.
   - Depois os ficheiros do fix são escritos (`applyProposals`), mas nada limpa essa cache.
   - O `review`, `security`, `ui`… parecem ler o diff **de antes** dos fixes dessa volta.
   - Exceções: `acceptance`, que usa outra chave de cache (120 KB), e voltas em que o guard repôs ficheiros.
   - Vale um teste.
2. `gates.push: 'auto'` não é consultado no passo de PR (o push aí é direto). Só é lido no push das fix runs.
3. `budget.onExceed: 'warn'` também **desliga os limites de tempo por passo** do ADR-0125. Nas runs do Autopilot nenhum passo de modelo tem limite de tempo.
4. No loop de fatias, o modelo basta **citar** `SLICES-COMPLETE` em qualquer parte da resposta para o loop parar.
5. Um revisor que dá timeout ou erro **não** conta como "sem resposta" (ADR-0122): falha a run com o seu próprio erro.
6. Ao saltar o `review` por a `acceptance` ter falhado, isso conta como mais uma categoria a falhar, o que pesa na regra de estagnação.
