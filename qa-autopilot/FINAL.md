# Relatório final — teste do Forgeloop Autopilot (5 cenários)

Fonte: `report-1.md` a `report-5.md` nesta pasta. Só 1 sessão lançou a app Electron (o e2e da linha de base); as outras testaram serviços, motor e git reais com adaptadores falsos. Sem modelo real, a qualidade do código gerado não foi testada.

## Veredicto
Linha de base verde (`npm run check`: 217 ficheiros, 2482 testes; e2e do Autopilot em 2,9 s) e caminho feliz intake→merge correto. Mas há **4 invariantes ou garantias de segurança que não se verificam na prática** (nada em produção, `.env` no git, scan de segredos, banda de risco) e **3 falhas de robustez** que param o trabalho (título longo, retoma, tarefa grande demais). Texto hostil nunca virou comando, e o merge-gate e a deteção de PRs sobrepostos comportaram-se bem.

## Falhas por prioridade (todas verificadas, salvo indicação)
| # | Sev. | Falha | Onde |
|---|---|---|---|
| 1 | Grave | `.env` do worktree não fica ignorado: `ensureIgnored` junta o caminho absoluto de `git rev-parse --git-path` dentro do worktree, e `git add -A` põe o `.env` em stage. O teste existente usa dois `git init`, por isso não apanha (F-3.1, viola o ADR-0098) | `core/editions/autopilot` env |
| 2 | Grave | Guarda "nada em produção" contornável: `createIntegrationBranch` compara com `includes` exato e aceita `release/1.0`, `refs/heads/main`, `origin/main` (o push real foi inferido do código) (F-1.1); `Main` passa por ser sensível a maiúsculas (F-1.2) | `services.ts:619` |
| 3 | Grave | Scan de segredos com buracos: não apanha `sk_live_` sem aspas, `pk_live_`, `whsec_`, segredo AWS nem URLs de BD com password; qualquer linha com "test" (ex. `latest`) anula a deteção; falha em silêncio acima de 20k linhas ou se o diff não for lido (F-3.2 a F-3.4) | ADR-0107 |
| 4 | Grave | Banda de risco "baixa" para pagamentos, cauções, S3 e assinaturas; só `auth`/`id-verification` dá risco alto (F-3.5) | ADR-0105 |
| 5 | Grave | Um título de tarefa com mais de 200 caracteres lança `ZodError` em todos os ticks e deixa TODAS as tarefas por processar (F-4.1) | `scheduler.ts:104/110`, `store.ts:134` |
| 6 | Grave | Tarefa presa depois de reabrir a app: fica `working` com o run `cancelled` e ocupa o único slot do projeto (F-2.2) | estado/retoma |
| 7 | Grave | `{{diff}}` usa `git diff HEAD` e ignora ficheiros novos: o revisor de cobertura e o de código veem o diff vazio quando a implementação só adiciona ficheiros (F-2.1) | `core/git.ts:148` |
| 8 | Grave | Tarefa que nunca cabe na janela de quota não é recusada nem partida: fica "Waiting for room…" para sempre (F-5.1) | projeção (ADR-0099) |
| 9 | Grave (por leitura do código, não executado) | O contexto de uma tarefa de arquitetura enche os 60 KB com instruções (41 KB) e ADRs; o código em `src` nunca chega ao modelo (F-5.2) | contexto da tarefa |
| 10 | Menor | Estimativa de custo sem piso: 3 amostras minúsculas fazem as XL "caberem" (F-5.5); janela de quota desconhecida = sem limite e sem aviso (F-5.4); `reserveFraction` é o máximo entre projetos (F-5.6) | scheduler |
| 11 | Menor | Tarefas além de `maxActiveTasks` são descartadas antes da projeção e nunca aparecem como `no-slot`; o utilizador não vê que esperam nem porquê (F-5.3, F-2.5) | scheduler/UI |
| 12 | Menor | Sanitização do título: BEL, ESC, bidi RLO e zero-width passam para o título do PR e o assunto do commit (F-4.2); um NUL bloqueia a tarefa com "That commit message is not acceptable." sem dizer a causa (F-4.3); `@everyone` e markdown do tracker ficam no PR (F-4.4) | PR/commit |
| 13 | Menor | Razão de bloqueio enganadora: diz "Code review still failing" quando essa revisão nunca correu (F-2.3); depois de um Stop o issue no Linear continua "In Progress" (F-2.4) | mensagens/tracker |
| 14 | Menor | Valor `live` do `.env` não ancorado (F-3.6); falhas F-3.7 a F-3.9 (gate, comandos, scan), ver `report-3.md` | ver relatório 3 |
| 15 | Escala (suspeito) | `store` só apaga `promoted|merged`; cada `upsertTask` reescreve o ficheiro inteiro, e o scheduler faz upsert de cada tarefa adiada em cada avaliação (F-5.7); `WorkView` lista tudo sem paginação (F-5.8) | `store.ts:138`, `WorkView.tsx:91` |
| 16 | Nit | O estado vazio de Work não leva a Projects (F-1.3) | UI |

## O que funcionou
- **Caminho feliz:** o worktree saiu de `develop`, o PR abriu contra `develop`, a evidência registou 3 verificações verdes com risco baixo, o merge só aconteceu após aprovação humana e o worktree foi limpo.
- **Texto hostil:** nunca virou comando, caminho ou template.
- **Merge-gate e screenshots:** `decideMerge` e os links de screenshots comportaram-se bem.
- **Ciclo de verificação:**
  - Os critérios de aceitação chegam ao revisor de cobertura.
  - Se a cobertura falha, a revisão de código é saltada.
  - Com testes ou cobertura sempre a falhar, o ciclo pára à 3.ª ronda sem PR.
- **Controlo de tarefas:** Stop e Resume funcionam, e o limite de uma tarefa ativa é respeitado.
- **Revisões e PRs:** as correções a partir de revisões submetidas e a deteção de PRs sobrepostos comportaram-se bem.

## Melhorias de produto
1. Comparar ramos de produção com `git check-ref-format`, nomes normalizados (minúsculas, sem `refs/heads/` nem `origin/`) e globs.
2. Tornar o scan de segredos **fail-closed** (falha ou diff grande = bloqueia ou avisa na evidência) e remover a supressão por palavra "test"; acrescentar padrões Stripe, AWS e URLs de BD.
3. Subir o risco por palavras do domínio: pagamentos, caução, assinatura, storage de fotos, dados pessoais.
4. Truncar o título na intake e isolar cada tarefa com `try/catch` no scheduler.
5. Reconciliar tarefas `working` sem run ativo no arranque.
6. Incluir ficheiros não rastreados no `{{diff}}` (`git add -N` ou `ls-files -o`) e avisar se o git falhar.
7. Recusar ou pedir decomposição quando uma tarefa excede a janela, e dar piso à estimativa de custo.
8. Orçamento de contexto por camada (instruções, ADRs, código) para o `src` nunca ficar de fora.
9. Mostrar na UI "N à espera: limite de 1 ativa".
10. Teste novo com `git worktree add` real para o `.env` e um teste de escala para o store.
11. Remover caracteres de controlo e bidi e neutralizar menções do texto vindo do tracker (como o ADR-0083 faz para o Slack).

## Por testar (limites desta ronda)
- **UI Electron:** só foi exercida no e2e da linha de base; teclado, aria e estados de erro ficaram por ver em execução.
- **Qualidade do código gerado:** não testável sem modelo real.
- **Conflito real de git:** o mundo falso devolve sempre `mergeable`, por isso não foi testado.
- **Sub-agentes e skills (ADR-0100/0101):** só leitura de código e testes unitários.
- **Escritas de volta ao tracker (ADR-0096/0097):** não têm pré-visualização nem confirmação; são automáticas nos eventos fixos. É nota de desenho, não defeito comprovado.
- **Aprendizagem por categorias de revisão (ADR-0108), `bench:*` e UI com centenas de eventos:** não corridos.
- **Push real para o remote e comportamento em macOS** (F-1.1 e F-1.2): inferidos do código, não executados.

Artefactos: scripts em `/tmp/qa-autopilot-{2,3,4}/`; o harness do cenário 4 está também em `qa-autopilot/report-4-harness-body.ts.txt`.
