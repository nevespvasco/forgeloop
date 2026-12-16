# Cenário 1 — FÁCIL: "Tasca do Zé" Daily Menu Board (CRUD + publish)
Contexto: restaurante em Leiria; o Zé escreve o menu do dia e quer uma web app: ele escreve o menu uma vez e aparece numa página pública e numa TV.
Utilizadores: Dono (edita no telemóvel ~10:00), Clientes (página pública, telemóvel), TV (browser fullscreen).
Fluxo: 1) /admin mostra o menu de hoje pré-preenchido com o de ontem. 2) adiciona/remove/edita pratos: nome, preço, categoria (sopa, peixe, carne, sobremesa), foto opcional. 3) Publish. 4) `/` e `/tv` mostram o novo menu. 5) Esgotado: prato riscado.
Must: editor de menu, publish, página pública, modo TV (fonte grande, sem scroll), toggle esgotado. Should: "prato do dia", secção fixa (bebidas, café). Nice: QR code para a página pública.
Dados: Dish{id,name,price,category,photoUrl,isFixed}; DailyMenu{date,dishes[],publishedAt}; MenuItemState{dishId,soldOut}.
Tech: Vue 3 + Vite, Supabase ou Firebase (dados+auth), Vercel. A TV faz polling a cada 60 s.
Aceitação: publicar < 30 s no telemóvel; TV legível a 5 m; página pública < 2 s em 4G.
