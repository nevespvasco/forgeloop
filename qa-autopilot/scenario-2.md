# Cenário 2 — FÁCIL-MÉDIO: Gym Class Booking com Waitlist (reservas, fila, promoção automática, notificações)
Contexto: ginásio "Box 42", ~25 aulas/semana (CrossFit, mobilidade, yoga); aulas enchem e há faltas; hoje usam WhatsApp.
Utilizadores: Membro (reserva, cancela, fila), Coach (vê inscritos, marca presença), Admin (horário, membros, penalizações).
Fluxo: 1) admin cria aulas recorrentes (ex. "CrossFit, Seg/Qua/Sex 19:00, capacidade 14, coach Rui"). 2) reservas abrem 7 dias antes. 3) membro reserva; se cheia, entra na waitlist. 4) cancelamento promove automaticamente o 1.º da waitlist e notifica. 5) cancelar grátis até 2 h antes; depois = "late cancel". 6) coach marca presença; quem reservou e faltou = "no-show". 7) 3 no-shows em 30 dias bloqueiam reservas 7 dias.
Must: calendário semanal, reservar/cancelar, waitlist com promoção automática, check-in de presença, penalizações. Should: email + push, histórico por membro. Nice: substituição de coach, avaliações.
Dados: ClassTemplate{id,name,weekday,time,capacity,coachId}; ClassSession{id,templateId,startsAt,capacity,status}; Booking{id,sessionId,memberId,status:booked|waitlisted|cancelled|late_cancel|attended|no_show,position,createdAt}; Penalty{memberId,reason,until}.
Tech: PWA Vue 3, API NestJS, Postgres, cron/fila (BullMQ) para gerar sessões e verificar no-shows, web push.
Aceitação: dois membros nunca ficam com a última vaga em simultâneo (sem overbooking); promoção da waitlist < 1 min após cancelamento.
