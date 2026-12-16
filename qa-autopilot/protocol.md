# Protocolo de teste do Forgeloop Autopilot (comum às 5 sessões)

Objetivo: testar o mais rigorosamente possível a edição **Autopilot** (`src/editions/autopilot/`, `src/core/editions/autopilot/`,
ADR-0093..0108) usando UM cenário de produto (ficheiro `scenario-N.md`) como texto de tarefa. Resultado: `qa-autopilot/report-N.md`.

## Ambiente (isolado, para correr em paralelo com as outras sessões)
- A app já está compilada (`out/`). NÃO corras `npm run build*` nem mexas em `out/`. NÃO edites código-fonte, NÃO faças commit/branch.
- Lança como em `e2e/autopilot.mjs` (playwright-core `_electron`): `--user-data-dir=$(mktemp -d)`, repositório git temporário como projeto,
  `FORGELOOP_DISABLE_UPDATES=1`, `--no-sandbox`. Usa `xvfb-run -a` se existir. Scripts e temporários em `/tmp/qa-autopilot-N/` (N = o teu cenário).
- Sem modelo real, sem contas, sem rede: usa providers/CLIs falsos e servidores locais como os testes do repo (`tests/`, `src/renderer/src/api/mock*`).
  Consequência: a QUALIDADE do código gerado por um modelo NÃO é testável; testa o orquestrador (intake, plano, worktree, verificação, evidência,
  guardas, merge-gate, limites, UI, erros, recuperação). Diz isto no relatório.

## Método
1. Lê só o necessário: secção "Autopilot edition" de `AGENTS.md`, os ADRs relevantes ao teu foco, `e2e/autopilot.mjs`. Usa grep/leituras dirigidas.
2. Alimenta o cenário como tarefa e percorre: intake → plano/decomposição → worktree → implementação (falsa) → verificação → evidência/risco → PR → revisão → merge-gate.
3. Faz casos negativos/hostis do teu foco (texto da tarefa hostil, falhas a meio, reinício da app, cancelar, limites, ramos proibidos, segredos).
4. Confronta com os invariantes do AGENTS.md (nada em produção, merge só via `decideMerge`, texto de tarefa nunca vira comando, etc.).
5. Verifica também a UI: estados de loading/vazio/erro, teclado, aria, mensagens compreensíveis (usa `page.evaluate`/texto; screenshot só se for defeito visual).

## Orçamento (o utilizador quer poupar tokens)
≤ ~60 chamadas de ferramenta. Sem dumps de ficheiros inteiros. Não repitas verificações já feitas. Pára quando o foco estiver coberto.

## Relatório (`qa-autopilot/report-N.md`, pt-PT, ≤120 linhas)
Secções: **Veredicto** (3 linhas) · **O que funcionou** (bullets curtos) · **O que falhou** · **Melhorias** · **Não testado e porquê**.
Cada falha: `F-N.k | severidade (bloqueante/grave/menor/nit) | área | repro exata | esperado vs obtido | evidência (ficheiro:linha/log) | sugestão | verificado|suspeito`.
Não corrijas nada. Resposta final na conversa: ≤10 linhas com o caminho do relatório e as 3 falhas mais graves.
