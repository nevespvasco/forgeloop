# Plano: encaminhamento, gates com resposta, flows legíveis, papéis e avaliação (2026-12-17)

Estado: proposta, nada implementado. Cada fase tem a sua ADR (números a partir de 0143, porque a 0142 já existe) e a
sua issue; os commits referem a issue (`feat(core): … (#NNN)`). As fases são independentes salvo onde se diz o contrário,
e cada uma fecha com `npm run check` verde e, quando cruza a bridge, `npm run e2e`.

Origem: uma comparação com um formato aberto de "fábricas como código". Fica aqui só o que encaixa nas regras do
AGENTS.md; o que foi excluído e porquê está no fim.

## Ordem e dependências

| Fase | O quê | Depende de | Esforço | App |
|---|---|---|---|---|
| 1 | Flow em pasta, com prompts em `.md` | nada | baixo-médio | ambas |
| 2 | Passo `route`: escolher o próximo passo, voltar atrás com limite | nada | médio-alto | ambas |
| 3 | Gates condicionais e resposta com nome | fase 2 para tirar partido total | médio | ambas |
| 4 | Papéis com nome | nada | médio | ambas |
| 5 | Avaliação das execuções por rubrica | nada (melhor depois da 4) | médio | Autopilot primeiro |
| 6 | Base de commit no run e comparação de presets | fase 5 para comparar qualidade | médio-alto | ambas |
| 7 | Seguir as versões de um template | nada | médio | ambas |

A fase 1 vai primeiro porque é barata, não mexe no engine e torna as fases seguintes revisíveis em pull request.

---

## Fase 1 — Flow em pasta, prompts em `.md` (ADR-0143, altera ADR-0018)

**Problema.** `.factory/flows/<nome>.flow.json` guarda prompts com `\n` escapados: num diff um prompt longo é uma linha
ilegível, e é o principal motivo para guardar flows no git (ADR-0018).

**Decisão proposta.**
* Novo formato, lado a lado com o atual (o `.flow.json` continua a ler-se e a escrever-se):
  ```
  .factory/flows/<nome>/flow.json        # o envelope de sempre, prompts substituídos por { "file": "prompts/<id>.md" }
  .factory/flows/<nome>/prompts/NN-<slug>.md   # um ficheiro por prompt ou system não vazio
  ```
* O nome do ficheiro **nunca** vem do id do passo (`Step.id` não tem padrão: pode ter `/`, `..`, `.`): é a posição
  (`01`, `02-03` dentro de um loop) mais um slug do título limpo (`[a-z0-9-]`, máx. 40) e sem repetidos. Só a referência
  `{ file }` no `flow.json` liga o prompt ao ficheiro; ler aceita qualquer nome dentro de `prompts/` que passe o leitor
  confinado.
* `schemaVersion` passa a aceitar campos `x-*` no envelope (não na `Factory`): guardados e devolvidos tal como vieram,
  nunca lidos pela app. Útil para outras ferramentas sem perder dados num ciclo export/import.
* Escrita estável como hoje: mesmos bytes ao gravar duas vezes, `\n` final, ordem fixa dos ficheiros.

**Onde mexe.**
* `src/core/project-flows.ts`: `listFlows` aceita pasta com `flow.json`; `readFlow` resolve `{ file }` pelo leitor
  confinado (`readProjectFile`: relativo, realpath dentro da pasta do flow, sem symlinks, tamanho por ficheiro e total);
  `writeFlow` escreve via `writeArtifact`. Um `file` que sai da pasta, não existe ou passa o limite torna o flow inválido
  com motivo e localização (`explainInvalidFlow`).
* `src/shared/factory-portability.ts`: nada muda no `FACTORY_FIELD_POLICY`; a separação em ficheiros acontece depois de
  `toPortable` e antes de `toImported`, para que as regras de import (trustCommands, schedule, afterOpen.autoFix,
  commandAccess…) se apliquem exatamente como hoje.
* O texto do `.md` é dado: entra no prompt como texto e só é renderizado na execução, como qualquer prompt.
* UI: no diálogo "Guardar no projeto", escolha entre "um ficheiro" e "pasta com prompts" (por omissão: pasta). Mock
  atualizado.

**Testes.** Ida e volta byte a byte; `file` com `..`, absoluto, symlink, inexistente, gigante; pasta com `.flow.json`
antigo ao lado; import repõe os interruptores de confiança. `tests/integrations-services.test.ts` e
`tests/api-contract.test.ts` (mesmo cenário no core e no mock).

---

## Fase 2 — Passo `route` (ADR-0144, altera ADR-0007 e ADR-0012)

**Problema.** O fluxo é uma lista: `when` só salta um passo. Não dá para "triagem → especificação, implementação ou
resposta direta", nem para "volta à especificação com o feedback".

**Decisão proposta.**
* Novo `StepKind` `route`, sem modelo, com:
  ```ts
  routes: { to: string /* id de um passo irmão */, when?: Condition }[]   // avaliadas por ordem; a primeira que vale ganha
  otherwise?: string | 'end'                                             // nenhuma vale; por omissão segue para o passo seguinte
  maxVisits?: number                                                     // por destino que esteja para trás, 1–5, por omissão 2
  ```
* Só pode apontar para **irmãos no mesmo nível** (topo, ou dentro do mesmo corpo de loop); nunca para dentro ou fora de
  um loop, parallel ou for-each. Mantém a regra "não aninha" do ADR-0012.
* As condições são as de hoje (`contains`, `not-contains`, `matches`, `judged`); `judged` em dúvida abre o gate
  `condition` como já acontece (ADR-0066). Nada de o modelo escolher o destino em texto livre.
* Saltar para a frente marca os passos do meio como `skipped` com motivo. Voltar atrás conta uma visita no destino; ao
  passar `maxVisits` o run falha com palavras fixas ("voltou N vezes a …"). Assim não há ciclos infinitos e o custo fica
  limitado pelo orçamento como sempre.
* Cada nova visita a um passo tem caminho próprio: `spec`, `spec@2`, `spec@3`. O `{{steps.spec.output}}` passa a ser a
  última visita; as anteriores ficam no registo de eventos.

**Onde mexe.**
* `src/shared/domain.ts`: `StepKindSchema`, `BaseStepSchema` (campos opcionais, persistência aditiva, sem bump de
  `SCHEMA_VERSION`) e a interface `Step`.
* Validação partilhada num `src/shared/route-helpers.ts` (sem Zod): destinos existem e são irmãos, não há `route` dentro
  de parallel, `maxVisits` dentro dos limites. Usado pelo editor, pelo planner e pelo core.
* `src/core/engine/steps.ts`: o `for (const step of steps)` passa a ciclo por índice com um mapa `visits`; o `route` é
  tratado aqui (não em `leaf.ts`) porque muda o índice.
* **Resume** (ADR-0113): o prefixo reaproveitado passa a ser a sequência de caminhos visitados (`spec`, `implement`,
  `spec@2`…), não o índice. Ponto de maior risco; testar antes de mais nada.
* `cache-plan.ts`: o olhar à frente para no primeiro `route`.
* Planner (`planner.ts`, ADR-0078): pode propor um `route`; a proposta passa pela validação antes de chegar à UI.
* UI: no editor, cartão do `route` com a lista de destinos; no grafo, arestas para a frente e para trás (tracejadas);
  na timeline, as visitas `@2`. Estados de carregamento, vazio e erro; teclado e aria. Mock com um exemplo.

**Testes.** Engine com provider falso: cada ramo, `otherwise`, `end`, voltar atrás até ao limite, `judged` em dúvida com
e sem pessoa, cancelar a meio, resume a seguir a uma volta. `tests/bundle-graph.test.ts` continua verde (nada de Node no
engine). Um caso novo em `eval/cases.ts` se o loop de verificação usar `route`. e2e: um flow de três ramos corre na app.

---

## Fase 3 — Gates condicionais e resposta com nome (ADR-0145)

**Problema.** `gate` é `none | before | after`, sempre incondicional, e a resposta é aprovar/rejeitar/editar. Não dá
para "pede aprovação só se o plano mexer no esquema da base de dados", nem para usar "aprovado / rever" num passo
seguinte.

**Decisão proposta.**
* `gateWhen?: Condition` num passo: o gate `after` (ou `before`) só abre se a condição valer sobre o output (ou sobre a
  entrada, no `before`). Mesmas condições e o mesmo tratamento da dúvida.
* `gateChoices?: { value: string; label: string }[]` (2–5, `value` em `[a-z0-9-]`, texto curto): a pessoa escolhe uma; o
  valor fica no `StepRun` como `gateAnswer` e num evento `approval.resolved`.
* `Condition` ganha `of?: 'output' | 'gate'` (por omissão `output`); `source` fica como está. Com `of: 'gate'` um `when`
  ou um `route` testa a escolha (`contains: revise`). Não se usa `'<id>.gate'` porque um id pode conter `.`. O valor
  só vem da lista fixa, nunca de texto que a pessoa ou o modelo escreveram, por isso é seguro de comparar.
* Um gate com escolhas é como um gate com perguntas (ADR-0061): **a política nunca o decide**, nem no Autopilot. Sem
  ninguém para responder (agendado, CI, edição sem pessoa) o passo é recusado: na dúvida é não. A condição `gateWhen`
  pode ser decidida pela política como hoje; a escolha, não.

**Onde mexe.** `domain.ts` (campos opcionais), `ApprovalDecision` em `src/shared/api.ts` (`choice?: string`),
`src/core/engine/gate.ts` e `leaf.ts`, `conditions.ts` (nova fonte), `RunManager` (validar que a escolha está na lista),
o painel de aprovação na UI e o mock. `tests/api-contract.test.ts` com uma escolha válida e uma inválida.

---

## Fase 4 — Papéis com nome (ADR-0146)

**Problema.** Um "revisor de segurança" (system, skills, nível, esforço) repete-se em cada passo e em cada fábrica.

**Decisão proposta.**
* `roles?: Role[]` na fábrica, `Role = { id, title, system, skills?, tier?, effort?, providerId?, model? }`.
* `Step.roleId?`: o passo herda o que não define; o que define ganha (mesma regra de `skills` hoje: ausente herda,
  `[]` limpa). Um resolvedor puro em `src/shared/roles-helpers.ts`, usado pelo engine e pela UI.
* Classificação em `FACTORY_FIELD_POLICY`: `roles` **viaja** (como `steps`); `providerId`/`model` dentro de um papel
  passam pela mesma limpeza de providers desconhecidos que os passos (`scrubStepProviders`). Os nomes de skills são
  só nomes, como hoje.
* No Autopilot, a tabela de `subagents.ts` passa a gerar papéis, para haver um só conceito.

**Testes.** Resolvedor (ausente, vazio, sobreposição), export/import, preset que muda o modelo de um nível usado por um
papel, mock.

---

## Fase 5 — Avaliação por rubrica (ADR-0147)

**Problema.** O ADR-0127 diz que nada julga a qualidade das respostas; o ledger (ADR-0118) só regista falhas e o Usage
(ADR-0108) só conta. Não há um número de qualidade para comparar mudanças.

**Decisão proposta.**
* `scorers?: Scorer[]` na fábrica: `{ id, name, target: 'run' | { stepId }, rubric, labels: { value, score, description }[],
  passingScore, sampling }` (2–6 rótulos, `score` 0–1, `sampling` 0–100, por omissão 0 = desligado).
* Corre **depois** do run terminar, nunca o bloqueia nem o altera. Usa o nível `fast` por omissão; o custo conta para o
  orçamento diário e o run não começa a avaliação se o limite estiver perto.
* O que o avaliador recebe: a tarefa, o diff e o resultado da verificação, já limpos e com limite (os mesmos que o
  manager usa); nunca segredos.
* A resposta é hostil: um bloco com só `label` lido por um parser de palavras fixas (como `parseDiagnosis`); fora da
  lista, ou sem bloco, é "sem nota", nunca uma nota. Uma justificação curta fica como texto inerte.
* Classificação em `FACTORY_FIELD_POLICY`: `scorers` **viaja**, mas o import repõe `sampling` a 0 em todos (como
  `trustCommands`, `schedule` e `afterOpen.autoFix`): um flow de outra pessoa nunca gasta dinheiro sem a pessoa o ligar.
  Teste no `toImported`.
* Resultados em `scores.json` (local à máquina, nunca exportado, não é campo da `Factory` a não ser a definição).
  Mostrados no run e no Usage (média por fábrica e por preset, ao longo do tempo).
* Nada parte de uma nota: nem um run, nem uma correção, nem uma escrita num tracker.

**Testes.** Parser (rótulo válido, inventado, vazio, JSON partido), amostragem, orçamento, mock com notas falsas.
`npm run eval` ganha um caso que garante que uma nota nunca muda o resultado do run.

---

## Fase 6 — Base do run e comparação de presets (ADR-0148, reabre uma alternativa do ADR-0127)

**Problema.** Para saber se um preset ou um papel novo é melhor, falta repetir a mesma tarefa no mesmo ponto do código.
O ADR-0127 recusou repetir runs contra modelos reais *como teste de regressão*; aqui o objetivo é outro (escolher
modelos), é sempre a pedido e custa o que a pessoa vê antes.

**Decisão proposta.**
* `Run.baseCommit?: string` (40 hex, lido por `git rev-parse HEAD` com `execFile` no arranque, quando há repositório) e
  `Run.baseDirty?: boolean` (havia alterações por gravar). Um run em modo `folder` com a árvore suja não reproduz o mesmo
  ponto: o botão avisa e não compara sem confirmação explícita.
* Botão "Comparar com outro preset" num run terminado: mostra o custo estimado (previsão do ADR-0028), e com a
  confirmação cria um worktree nesse commit e corre a mesma fábrica e tarefa com o preset escolhido, como run normal
  (trigger `manual`, aprovações iguais).
* Vista lado a lado: custo, tokens, duração, rondas de verificação, nota (fase 5), diff.
* Mais tarde, uma "coleção" de tarefas fixas por projeto para repetir; fica fora desta fase.

---

## Fase 7 — Seguir as versões de um template (ADR-0149, altera ADR-0045)

* O template ganha `version` (inteiro que sobe ao gravar); a fábrica guarda `templateVersion`.
* Quando o template sobe, a fábrica mostra "template atualizado: ver diferenças / aplicar". Aplicar é sempre um clique e
  nunca muda interruptores de confiança, orçamento, agendamento nem projeto (como ADR-0027).
* Nada é aplicado sozinho.

---

## O que fica de fora, de propósito

| Ideia | Porquê | Decisão |
|---|---|---|
| Sandboxes na nuvem | Local-first, sem servidor | ADR-0001, rede no AGENTS.md |
| Webhooks a chegar e gatilhos por evento na app assistida | Nada arranca sozinho; sem servidor; sem polling | ADR-0110, ADR-0013 |
| Hooks que correm scripts do repositório | Executar código de um ficheiro importado | Regras de segurança, ADR-0010 |
| Servidores MCP declarados no flow | A CLI não arranca MCP próprio | ADR-0130 |
| O agente escolher o caminho em texto livre | Output do modelo é hostil | ADR-0007, ADR-0066 |
| Âmbitos aninhados | Complexidade sem ganho | ADR-0012 |

Possíveis mais tarde, cada um com ADR própria: agendamento por cron completo (dias da semana), segredos com nome
injetados num passo de comando (toca ADR-0010), passos de comando num contentor Docker local (como o ADR-0137).

## Riscos

* **Resume com voltas atrás** (fase 2) é o ponto mais frágil: escrever os testes de resume antes do código.
* **Desenho do grafo** com arestas para trás pode ficar confuso: limitar a destinos irmãos ajuda.
* **Custo da avaliação** (fase 5): desligada por omissão, amostragem e orçamento.
* Docs e ADRs descrevem cada ideia pelo que é, sem nomear outros produtos (AGENTS.md).
