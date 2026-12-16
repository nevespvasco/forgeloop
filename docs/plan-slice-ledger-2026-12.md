# Plano: registo de fatias, conversa nova por fatia e limite de auto-compactação (2026-12-15)

Estado: proposta, nada implementado. Decisões que muda: ADR-0117 (loop de fatias) e ADR-0132 (uma conversa por fase).
Tudo junto vai numa ADR nova (ADR-0133).
A janela de compactação segue a do Claude Code para cada modelo (secção 2): a app não a muda por omissão.

## 1. Porquê: o que o run `run_mxozgs0r2uzrkq` mostrou

Task XL "Interface de Pesquisa e Pedido de Filmes e Séries", 6 fatias, Claude CLI 2.1.347 (opus nas fatias).

| Fatia | Conversa | Contexto início → fim | Tokens brutos | Turnos |
|---|---|---|---|---|
| 1 | nova | 32k → 126k | 1,7M | 23 |
| 2 | continuou a 1 | 198k → 340k | 9,5M | 41 |
| 3 | nova (passou os 160k) | 101k → 200k | 2,9M | 23 |
| 4 | nova | 76k → … | … | … |

As três causas, da maior para a menor:

1. **O prompt de cada fatia cola a resposta inteira da anterior** (`{{steps.slice.output}}`), com o conteúdo de todos os ficheiros
   propostos: 73k caracteres na fatia 2 e 160k na 3. Esses ficheiros já estão aplicados na worktree, por isso colá-los é redundante.
   Por causa disto, mesmo uma fatia com conversa nova começa nos ~100k.
2. **O estado das fatias é texto livre.** O modelo descobre qual é a fatia seguinte a ler o seu próprio "Done so far", e o fim do loop
   depende de ele escrever `SLICES-COMPLETE`.
3. **A conversa só é cortada entre passos.** A fatia 1 acabou abaixo dos 160k, por isso a fatia 2 continuou-a e cresceu até 340k sem
   nada a travar. O CLI também não compactou, porque o limite por omissão dele é muito mais alto (ver 2).
   - Medição: o pico real da fatia 2 foi de ~278k de contexto. Houve um turno que aparece com 551k, mas era uma chamada a uma
     ferramenta do servidor (`server_tool_use`) que soma duas leituras de ~274k. Não foi compactação: no transcript não há
     `compact_boundary` nem resumo.
4. **Os testes da fatia 1 terminaram vermelhos** (`exit code: 2`, erros de `tsc` em testes que já existiam). A fatia 2 corrigiu-os
   antes de fazer o seu trabalho. Qualquer regra de "fatia feita" tem de contar com projetos que já falham antes da task.

## 2. O que o Claude Code faz por omissão (documentação oficial, CLI 2.1.347)

Fontes: code.claude.com/docs/en/model-config.md ("Default auto-compact thresholds"), headless.md, env-vars.md, agent-sdk/agent-loop.md.

* A auto-compactação trabalha sobre uma **janela**: a quantidade de contexto que pode encher antes de compactar. Por omissão é `auto`.
  - Nos modelos atuais com 1M de contexto (Opus 4.7+, Sonnet 5+, Haiku 5.5, Fable), `auto` = **janela de 400k, e compacta por volta
    dos 367k** (~92% da janela).
  - `claude -p` usa `auto` quando nada é definido. Por isso a fatia 2, com 340k, nunca compactou.
* Há três formas de mudar o valor:
  - `--autocompact <n>`: tamanho da janela, mínimo 100k, aceita `200000`, `200k` ou `200`. Ganha às settings só para essa execução e
    nunca passa a janela do modelo.
  - Settings: `autoCompactWindow` e `autoCompactEnabled`.
  - Variáveis de ambiente: `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (a de maior precedência, ganha também à flag), `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`,
    `DISABLE_AUTO_COMPACT` e `DISABLE_COMPACT`.
* Não verificado por teste, só pela documentação: a precedência da variável de ambiente sobre a flag, e os campos de
  `compact_boundary`. O PR 3 começa por confirmar isto com o CLI instalado.
* Quando compacta, o stream emite `{"type":"system","subtype":"compact_boundary", …}`. Os campos não estão documentados; em SDKs de
  terceiros aparecem `compact_metadata.trigger` e `pre_tokens`.
* Ao retomar com `--resume` uma conversa que já passou os 400k, o CLI usa uma janela de 1M até essa conversa compactar.

**Como alinhamos com isto: a janela segue o modelo, como no teu Claude Code**

* **Por omissão, a app não passa `--autocompact`.** O CLI usa `auto`, a mesma janela que vês no teu Claude Code (400k no opus,
  sonnet e haiku atuais).
  - Se mudares a janela no teu Claude Code (`/autocompact`, que guarda um valor por modelo nas settings), os runs passam a usar esse
    mesmo valor sem mais nada.
  - Quem quiser outro valor só para a app põe `--autocompact <n>` nos argumentos do provider Claude CLI, que a app já passa tal como
    estão.
* **Os limites da app passam a depender do modelo,** em vez dos 160k fixos.
  - A app calcula a janela de cada modelo com as mesmas regras da documentação (tabela na secção 3.4).
  - O corte entre passos fica numa fração dessa janela: 40%, ou seja 160k num modelo de 400k (igual a hoje) e 80k num de 200k.
* **Porque chega o valor por omissão.** Com o registo de fatias e o prompt mais pequeno, uma fatia começa à volta dos 40–50k e cresce
  100–200k. Fica abaixo dos ~367k em que o `auto` compacta, por isso a compactação só aparece como rede de segurança num passo fora do
  normal.
* Se a pessoa tiver `CLAUDE_CODE_AUTO_COMPACT_WINDOW` no ambiente, essa variável continua a mandar, como no Claude Code dela.

## 3. O que vai mudar

### 3.1 Registo de fatias gerido pelo motor (substitui o "Done so far" em texto)

* **A lista é estruturada.** O `SLICES_PLAN_PROMPT` passa a pedir um array JSON:
  `[{ "title": …, "delivers": …, "doneWhen": … }]`, com 2 a 6 itens.
* **Novo parser `parseSliceList`** em `src/shared/slices.ts` (sem Zod, usado pelo motor e pelo mock):
  - Reutiliza `firstJsonArray` (exportado de `for-each.ts`) e cai para uma lista numerada em markdown, em que cada `N.` abre um item
    e as linhas indentadas pertencem a esse item.
  - Limites: no máximo 6 itens; título até 120 caracteres; texto do item até 2000; caracteres de controlo removidos.
  - O `parseItemList` não serve aqui, porque partiria as sub-alíneas em itens diferentes.
  - **Se não conseguir ler a lista, o loop corre como hoje** (prompt antigo), e o passo regista a razão.
* **O registo fica no estado do run**, não num ficheiro da worktree. Assim não acaba no PR e o modelo não o pode editar.
  - Novo campo opcional `StepRun.ledger?: { items: { title: string; text: string }[]; done: number[]; attempts: number[] }`
    no `StepRun` do loop. É uma mudança aditiva, sem `SCHEMA_VERSION`.
* **Avanço decidido pelo motor**, em `src/core/engine/loop.ts`, com uma nova opção no loop: `items: { from: 'slices' }`.
  - Cada passo trabalha no primeiro item que não está feito.
  - Um item fica **feito** quando o `slice-check` desse passe termina com `exit code: 0`, a mesma regra do `baseline`.
  - Se o check falhar, o passe seguinte repete o mesmo item, com o fim do output dos testes e a instrução de os corrigir primeiro (como
    hoje). **Cada item tem no máximo 1 tentativa extra.**
  - Se a tentativa extra também falhar, o item fica **"feito com checks a falhar"** (`failedChecks` no registo) e o loop passa ao
    seguinte. Não pára o run: o `baseline` da verificação corre sempre, por isso a verificação vai apanhar a falha. Isto cobre os
    projetos que já falham antes da task, como neste run.
  - **Limite total:** `itens + 3` passes, nunca mais de 9. Se o limite chegar antes de tudo estar feito, o loop termina com
    `loopEnd.reason = 'limit'` e a verificação segue como hoje.
  - O loop pára quando todos os itens estão feitos (`loopEnd.reason = 'items'`).
  - As regras de avanço ficam numa função pura (`advanceLedger` em `shared/slices.ts`), testada sem motor.
  - `SLICES-COMPLETE` deixa de ser preciso quando há registo. Continua a funcionar como fallback.
* **Retomar (ADR-0113):** o registo é reconstruído a partir das rondas copiadas, olhando para o resultado do `slice-check` de cada uma.
  Assim, retomar continua dentro do loop sem pedir nada ao modelo.
* **Variáveis do prompt.** Reutilizam os nomes do for-each e são renderizadas uma só vez:
  - `{{each}}` (texto da fatia atual), `{{each.index}}` e `{{each.total}}`;
  - mais `{{each.done}}` (títulos das fatias feitas, um por linha) e `{{each.todo}}` (títulos das que faltam).
  - O texto vem do modelo, por isso é hostil: entra só como valor, nunca como comando nem caminho.
  - Verificado: dentro de um for-each, `outputsOf` em `core/engine/base.ts` troca os outputs com base em `ctx.scope`, não em
    `ctx.each`. Por isso o loop pode preencher `ctx.each` sem mudar o que `steps.slices.output` e `steps.slice-check.*` devolvem.
    Não se põe `ctx.scope`.
  - Variáveis e passos novos também têm de entrar em:
    - `BUILTIN_VARIABLES` e na validação de variáveis em `shared/template.ts`;
    - `promptBreakdown`;
    - `cache-plan.ts` (`each.done` e `each.todo` não são estáveis);
    - as variáveis montadas em `pull-request.ts`.
  - A opção `items` do loop mexe em `BaseStepSchema` e na interface `Step` (ver Gotchas no AGENTS.md), sempre opcional.
  - Na app normal, o editor de factories não mostra esta opção. Uma factory importada que a traga é lida, mas o editor não a cria.

### 3.2 Prompt de cada fatia mais pequeno

Novo `SLICE_RULE` em `factory-builder.ts`:

```
Slice {{each.index}} of {{each.total}}, the only one to build now:
{{each}}

Already built (open the files in the project folder if you need them; they are not pasted here):
{{each.done}}

Still to come, not now:
{{each.todo}}

Notes from the last pass:
{{steps.slice.notes}}

Output of the project's tests after the last pass (its end):
{{steps.slice-check.output}}
```

* **Sai `{{steps.slice.output}}`.** No seu lugar entra `{{steps.slice.notes}}` (variável de passo): a secção "Notes for the next slice:" que o modelo escreve no
  fim da resposta. É extraída por um helper em `shared/slices.ts`, com no máximo 1500 caracteres e 15 linhas.
  - Os blocos de ficheiros saem com o parser que já existe: um `stripArtifacts` ao lado de `extractArtifacts` em `shared/artifacts.ts`,
    com as mesmas regras de fences. Nada de uma regex nova.
  - **No PR 1, enquanto não há registo,** as notas mantêm as linhas "Done so far:" tal como o modelo as escreveu, e `SLICES-COMPLETE`
    continua a funcionar. Sem isso, o modelo perdia a única indicação de que fatias já estão feitas.
* **Sem variável `tail`.** O output de um comando já chega aos prompts encurtado por `commandOutputForPrompt` (falhas e o fim), por
  isso não foi preciso uma variável nova.
* **A tarefa e as "Checks chosen" continuam no prompt.** Ocupam ~8k caracteres e são o que define "feito".
* Prompt estimado por fatia: ~20k caracteres, contra 92k–180k hoje.

### 3.3 Conversa nova em cada fatia (ADR-0132 ajustada)

* Em `src/core/engine/sessions.ts`, num loop com `items`, o âmbito da conversa passa a ser o passe (`phase:build#3`) e não o loop
  inteiro.
* O loop de verificação continua com uma conversa partilhada entre rondas, como a ADR-0132 quer para as correções.
* O loop de verificação usa o corte por modelo da secção 3.4 (160k num modelo de 400k, como hoje).

### 3.4 Janela de compactação por modelo

* **Nova função pura `autoCompactWindow(model, contextWindow)`** em `src/shared/claude-cli-windows.ts` (sem Zod). Segue as regras
  documentadas do `auto`:

  | Modelo | Janela de contexto | Janela `auto` | Compacta por volta de |
  |---|---|---|---|
  | Modelos atuais com 1M nativo (Opus 4.7+, Sonnet 5+, Haiku 5.5, Fable) | 1M | 400k | ~367k |
  | Sonnet 4.6 e Opus 4.6 sem `[1m]` | 200k | 200k | ~184k |
  | Outro modelo conhecido | a do modelo | a do modelo | perto do limite |
  | Desconhecido | a que o CLI reporta | `min(janela, 400k)` | |

  - O modelo vem das chaves de `modelUsage` no resultado do CLI, que o `claude-stream.ts` já lê para a janela de contexto. Esse texto é
    hostil: só é comparado com padrões conhecidos e com tamanho limitado, nunca usado noutro sítio.
  - Se os argumentos do provider tiverem `--autocompact <n>`, a janela é esse `n`, limitado à janela de contexto do modelo.
  - Os valores e a data de verificação ficam num comentário com a ligação à documentação. Quando o Claude Code mudar o `auto`, é só
    esta tabela que muda.
* **O `StepRun.context` ganha `compactWindow?`** (aditivo): a janela usada nesse passo. A UI mostra o contexto como "278k de 400k".
* **Em `src/core/engine/sessions.ts`:**
  - `tooFullToContinue` passa a usar `HANDOFF_SHARE = 0.4` da janela do modelo, em vez de `HANDOFF_TOKENS = 160_000` e da fração de 85%.
  - Um passo sem janela conhecida usa 160k, o valor de hoje.
* **Em `src/core/providers/claude-stream.ts`:**
  - Lê `system/compact_boundary` com um schema tolerante: só `pre_tokens` (número) e `trigger` (`auto` ou `manual`); o resto é ignorado.
  - Emite um chunk `compacted`.
  - O passo ganha a nota "The conversation was compacted at Nk tokens" e um contador `StepRun.compactions?` (aditivo).
  - É assim que se vê quando o `/autocompact` da pessoa ou o `auto` atuaram, mesmo sem a app saber o valor de antemão.
* **Fica como está:**
  - `cli.ts` não acrescenta flags de compactação. Não é preciso sondar `--help`, nem há risco com CLIs antigos.
  - `--disable-slash-commands` não muda, e não mandamos `/compact` à mão.

## 4. Ordem de trabalho: três PRs pequenos, cada um com issue própria

1. **PR 1, prompt mais pequeno sem mudar o motor.**
   - Extrair "Notes for the next slice" para uma variável sem ficheiros (variável de passo, `steps.slice.notes`).
   - Tirar `{{steps.slice.output}}` do `SLICE_RULE`, mantendo nas notas as linhas "Done so far:" e o `SLICES-COMPLETE`.
   - É a mudança com mais efeito por linha alterada, e pode sair já.
2. **PR 2, registo de fatias e conversa por fatia.**
   - `shared/slices.ts`, `items` no loop, `StepRun.ledger`, as variáveis `each.*` no loop, o âmbito por passe em `sessions.ts`.
   - O novo `SLICES_PLAN_PROMPT`, a ADR-0133 e as alterações a `architecture.md`.
3. **PR 3, janela por modelo.**
   - `autoCompactWindow`, o corte entre passos por modelo, `StepRun.context.compactWindow`, `compact_boundary` e
     `StepRun.compactions`.
   - Começa por confirmar com o CLI instalado o que a documentação não garante: os campos de `compact_boundary` e o nome do modelo em
     `modelUsage`.

## 5. Testes

* `tests/slices.test.ts` (novo):
  - parser com JSON, markdown numerado com sub-alíneas, lixo, mais de 6 itens, caracteres de controlo e itens enormes;
  - extração de notas sem blocos de ficheiros.
* `tests/edition-factory.test.ts`:
  - o `SLICE_RULE` já não referencia `steps.slice.output`;
  - o loop tem `items`;
  - o limite é `itens + 3`, no máximo 9.
* Testes do motor do loop (com um provider falso):
  - avança só com `exit code: 0`;
  - repete a fatia que falhou uma vez e depois marca-a como "feita com checks a falhar" e segue;
  - um projeto que já falha antes da task não prende o loop na fatia 1;
  - pára em `items`;
  - fallback quando a lista não se lê;
  - retomar reconstrói o registo;
  - `{{each}}` não é re-expandido.
* `tests/claude-cli-sessions.test.ts`:
  - âmbito por passe num loop com `items`;
  - o loop de verificação continua partilhado;
  - `autoCompactWindow` para cada linha da tabela, com modelo desconhecido e com `--autocompact` nos argumentos do provider;
  - o corte entre passos a 40% da janela (160k e 80k);
  - a app não acrescenta `--autocompact` aos argumentos;
  - `compact_boundary` hostil ou malformado é ignorado sem rebentar.
* `tests/api-contract.test.ts`: se o mock da edição mostrar o registo, o mesmo cenário corre contra o core e contra o mock.
* `npm run check` em cada PR. `npm run e2e` no PR 2, porque o `StepRun` atravessa a bridge e o run view lê-o.

## 6. UI (PR 2, pequeno)

* No nó do loop no run view: "Fatia 3 de 6: <título>", com as feitas marcadas. É texto simples, porque os títulos são hostis.
* No mock da edição (`src/editions/autopilot/renderer/.../api/mock*`), um run de exemplo com o registo, para o `dev:ui:autopilot` o mostrar.

## 7. Como medir se resultou

* Correr uma task XL parecida com a do run de referência e comparar com a tabela da secção 1, usando o script de sessões
  (tokens brutos, efetivos e contexto por turno, por fatia).
* Metas:
  - o prompt de cada fatia fica abaixo dos 25k caracteres;
  - nenhuma fatia começa acima dos 60k de contexto;
  - nenhuma passa os 40% da janela do modelo (160k no opus atual) sem compactar;
  - o total do loop de fatias desce para menos de metade (de ~16M brutos para <8M).
* Se uma fatia passar a repetir-se mais por falta de contexto (mais tentativas falhadas), isso aparece no registo (`attempts`) e é
  o sinal para rever as notas entre fatias.

## 8. Fora deste plano

* O loop de verificação (10 revisores, até 3 rondas). Ganha o corte por modelo da secção 3.4, mas não mexe no registo.
* Os readers e o `{{files}}` nas tasks sem readers. Aqui o "Project context" era só a árvore (3k caracteres), por isso não pesou.
