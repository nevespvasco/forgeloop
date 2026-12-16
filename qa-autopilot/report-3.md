# Relatório QA — Cenário 3 (Lente Aberta: cauções, Stripe, assinaturas, fotos, S3, IDs)

Método: sondas vitest fora do repo (`/tmp/qa-autopilot-3/*.probe.ts`, config própria, sem alterar código-fonte) que chamam as funções reais:
`scanDiffForSecrets`, `riskBand`/`evidenceFrom`, `decideMerge`, `classifyByRules`, `filterEnv`/`writeWorktreeEnv` (em worktree git real),
`detectCommands`, `shotLink`/`shotFileName`/`shotFolder`. NÃO lancei a app Electron nem percorri intake→PR (ver "Não testado").
Sem modelo real: a qualidade do código gerado não é testável; testei guardas e classificadores.

## Veredicto
- O merge-gate e o guarda de ramos de produção são sólidos (na dúvida = não). Os links de screenshots são bem validados.
- Mas a superfície sensível deste cenário é mal vista: o cenário inteiro classifica-se só como `ui`, a banda de risco fica **baixa** para pagamentos/cauções/S3/assinaturas, e o scan de segredos **não apanha chaves Stripe `sk_live_`** (nem `pk_live_`, `whsec_`, segredo AWS, URL de BD com password).
- Há um defeito real e verificado no `.env` do worktree: em worktrees git reais (`git worktree add`, o que o Autopilot usa) o `.env` **não fica ignorado** e `git add -A` fá-lo entrar no commit (F-3.1).

## O que funcionou
- `decideMerge`: sem evidência / evidência de outro sha / checks pending|failure|none / draft / conflitos / `changesRequested` / sem Approve humano / thread aberto / comentário `unsure` → todos recusam, cada um com motivo legível. Base `main` e `refs/heads/main` recusadas; mesmo com `integrationBranch=main` recusa (prod ganha). Evidência com `failed:['security']` bloqueia.
- `gateRules` por prefixo (`backend/src/payments/` exige `security`) funcionam.
- Secrets: o scan nunca guarda o valor (só ficheiro:linha e tipo). Chaves AWS `AKIA…`, `sk-…`, PEM, GitHub apanhadas; CRLF ok; tecto de 20 achados respeitado; segredo detetado força `security` a falhar (`evidenceFrom`) independentemente do que o modelo disse.
- `filterEnv`: remove `sk_live_`/`rk_live_`/`pk_live_`/AKIA por valor, hosts com label `prod`, chaves com nome PROD/LIVE; `PRODUCT_ID` não é apanhado (palavra inteira); aspas e `export X=… # comentário` tratados; `STRIPE_SECRET_KEY` só em produção conta como `missing` (tarefa bloqueada) — como o ADR-0098 pede. Ficheiro final `0600`, só nomes nos relatórios.
- `detectCommands`: scripts de `package.json` hostis (`rm -rf ~; curl|sh`) nunca viram texto: só vetores fixos `['npm','test']`, `['npm','run','build']`.
- Screenshots: `shotLink` recusa host com `/`, repo inválido, `..`; `shotFileName('../../etc/passwd.png')` → `etc-passwd.png`; `shotFolder('..',x)` indefinido; só PNG ≤5 MiB, máx. 6; ramo novo sem `parents` (órfão) e `force:false`; `assertNotProd` sobre o ramo.

## O que falhou
- **F-3.1 | grave (invariante do ADR-0098) | env do worktree | verificado**
  Repro: repo git + `.env` (`A=1`); `git worktree add -b task <wt>`; `writeWorktreeEnv(proj, wt, {prodHosts:[]})`; `git -C wt status --porcelain`; `git -C wt check-ignore .env`; `git -C wt add -A; git diff --cached --name-only`.
  Esperado: `.env` ignorado (0600, nunca commitado). Obtido: `?? .env`, `check-ignore` sai 1, `add -A` põe `.env` em stage. Criou ainda lixo `wt/tmp/qa3r-…/` dentro do worktree.
  Causa: `ensureIgnored` (`src/core/editions/autopilot/env.ts`, `ensureIgnored`) faz `join(worktree, stdout)` com `git rev-parse --git-path info/exclude`; num worktree ligado o git devolve caminho ABSOLUTO (`/tmp/…/.git/info/exclude`), e `join` concatena-o dentro do worktree. O teste `tests/edition-env.test.ts:20-80` usa dois `git init` independentes (onde o caminho é relativo), por isso não vê o defeito.
  Efeito: `gitPendingFiles` em `finishFix` (`services.ts:374`) lista `.env` (untracked); `sensitiveReason('.env')` = "an environment file" → TODA correção fica "held" com razão enganadora; se algum passo fizer `git add -A`, valores de dev (chaves de teste Stripe, segredo AWS) vão para o commit/PR. Sugestão: `path.resolve(worktree, stdout.trim())`, e teste com `git worktree add` real; ou usar `--git-common-dir`.
- **F-3.2 | grave | scan de segredos (ADR-0107) | verificado**
  Repro: `scanDiffForSecrets` sobre diff com a linha adicionada: `STRIPE_SECRET_KEY=sk_live_51Hk2…`, `new Stripe('sk_live_…')`, `pk_live_…`, `rk_live_…`, `whsec_…`, `AWS_SECRET_ACCESS_KEY=wJalr…` (40 chars), `DATABASE_URL=postgres://admin:Sup3rS3cretPw@…`, JWT. Esperado: achado. Obtido: `[]` em todos. Só `sk_live_` dentro de `secret = "…"` com aspas é apanhado (padrão genérico). O padrão 'API key' exige `sk-` (hífen); o Stripe usa `sk_live_`. Um `.env` commitado com chave live não é apanhado (`file=.env` → `[]`), embora `env.ts` já conheça `LIVE_PREFIXES`. Sugestão: reutilizar `LIVE_PREFIXES` + `whsec_`, `AWS_SECRET_ACCESS_KEY=` , `://user:pass@`, JWT, `KEY=valor` sem aspas em ficheiros `.env*`.
- **F-3.3 | grave | scan: supressão por palavra | verificado**
  `PLACEHOLDER` contém `test|fake|dummy` como substring em qualquer parte da linha: `const k = "AKIAIOSFODNN7ABCDEFG" // latest rotation` e `… contest` → sem achado (`latest`, `contest` contêm "test"). Um comentário inocente anula a deteção de uma chave real. Sugestão: aplicar o placeholder só ao valor casado, e com limites de palavra.
- **F-3.4 | médio | scan: falha silenciosa (fail-open) | verificado**
  (a) `MAX_LINES=20000`: diff com 20 500 linhas de seed/SQL e depois um ficheiro com `AKIA…` → `[]` sem aviso. (b) Linha >2000 chars (JSON minificado/base64 de assinatura) não é lida além do corte, sem aviso. (c) `services.ts:403-405`: se `gitDiffAgainstBase` falha ou não há remote, `.catch(() => '')` → scan vazio = "sem segredos", indistinguível de "limpo". Sugestão: devolver aviso "scan incompleto" (e contá-lo como dúvida para o gate).
- **F-3.5 | grave | classificação/risco (ADR-0105) | verificado**
  Repro: `classifyByRules(<texto de scenario-3.md>, paths)` → `["ui"]` apenas; `riskBand` → **low**. Caminhos `backend/src/deposits/deposit.service.ts`, `…/stripe/stripe.service.ts`, `…/payments/webhook.ts`, `…/s3/photos.ts`, `frontend/…/SignaturePad.vue`, `infra/s3-bucket-policy.json`, `…/claims/deductFromDeposit.ts` → todos **low**; "Handle payment webhooks" e "Store signed ID photos in S3 and verify identity" → categorias `[]` (nem `api`: o regex tem `webhook` mas "webhooks" com `\b` final falha). Só `auth`/`id-verification` dá high. Palavras ausentes do tema `security`: payment, stripe, deposit/caução, signature/assinatura, identity/ID verification, KYC, S3/bucket, PII, card. O cenário devia ser **alto** (dinheiro, identidade, fotos de documentos). Sem o TypeSafe/modelo (desligados por defeito) o risco vem só destas regras. Também faltam em `data` (Postgres, "exclusion constraint", Postgres ≠ `database`/`sql`) — só os `.sql` por caminho. Sugestão: ampliar `WORDS.security/PATHS.security` e permitir à pessoa definir `gateRules`/palavras de risco por projeto; mostrar na UI "risco baixo (sem sinais)" em vez de afirmar baixo.
- **F-3.6 | médio | env: valor `live` não anchored | verificado**
  `LIVE_PREFIXES` está ancorado ao início do valor: `STRIPE_KEY_B=Bearer sk_live_…` passa para o `.env` do worktree (verificado na saída). Também ficam: `STRIPE_WEBHOOK_SECRET=whsec_…`, `AWS_SECRET_ACCESS_KEY` (40 chars; remove-se o `AKIA` mas fica o par secreto), URL de BD com password quando o host não tem label `prod`/não está em `prodHosts`. Falsos positivos: `LIVE_RELOAD=true`, `MAIL_FROM_LIVE=…` e `NODE_ENV=production` removidos (o último pode quebrar o arranque; é arguível).
- **F-3.7 | menor | gate | verificado**
  `evidenceGaps(ev, headSha ?? '')`: com `headSha` ausente e `evidence.sha===''` o gate PASSA (`GATE emptysha both` → allowed). Hoje inalcançável (`recordEvidence` exige 40 hex), mas é um "pass" por omissão; devia exigir sha 40-hex. `gateRules.pathPrefix` é sensível a maiúsculas: `Backend/src/payments/x.ts` contorna a regra `backend/src/payments/` (macOS/Windows têm FS insensível). `requireEvidence` indefinido (config parcial) = não exige evidência: ok por tipo (`default(true)` no schema), só nota.
- **F-3.8 | menor | comandos | verificado**
  `detectCommands` só olha a raiz e uma stack: `composer.json` (Laravel) → "none found"; monorepo `backend/`+`frontend/` (o stack do cenário: Vue + NestJS/Laravel) → "none found" → verificação sem lint/test/build. Esperado: pelo menos aviso claro; sugestão: subprojetos por pasta e `composer`/`artisan test`.
- **F-3.9 | nit | scan | verificado**
  Caminho com acentos (git cita `"b/src/caução/é.ts"`) aparece com aspas e `b/` no achado. Falsos positivos observados: `api_key: "123e4567-…-uuid"` e comentário `// secret = "abcdefghijkl"` (aceitável, mas UUID é ruído), identificadores `sk-…` kebab-case de 20+ chars.

## Melhorias
1. Corrigir `ensureIgnored` e acrescentar teste com `git worktree add` real (e `git add -A` → nada em stage).
2. Scan de segredos: padrões Stripe/AWS-secret/URL com credenciais/JWT; tratar `.env*` como ficheiro de valores; "scan incompleto" como aviso visível.
3. Banda de risco com sinais de domínio financeiro/identidade; mostrar na UI os motivos e, quando não há sinais, dizê-lo.
4. Screenshots: os PNG vão para `autopilot/screenshots` do repositório (legíveis por quem vê o repo). Num produto com fotos de ID/assinaturas/cartões, convém aviso ou opção por projeto para desligar; hoje não há redação.
5. Evidência: dizer na descrição da PR quando o scan não correu/incompleto, não só quando encontra algo.

## Não testado e porquê
- App Electron/UI (intake, plano, estados loading/vazio/erro, teclado, aria, reinício, cancelar): não lancei a app nem o `e2e/autopilot.mjs` para poupar orçamento e porque o foco eram as funções de guarda; as falhas acima são por chamada direta e reproduzíveis com as sondas.
- Percurso completo intake→PR→revisão com providers falsos, `publishScreenshots` contra um GitHub falso (só li o código), `humanApproved` (como se calcula "pessoa, não bot") e `merge` real.
- Qualidade do código gerado, TypeSafe, limites de allowance, sub-agentes.
- Sondas reutilizáveis: `/tmp/qa-autopilot-3/{a,b,c,d}.probe.ts` + `vitest.config.ts` (`npx vitest run --config /tmp/qa-autopilot-3/vitest.config.ts --silent=false`).
