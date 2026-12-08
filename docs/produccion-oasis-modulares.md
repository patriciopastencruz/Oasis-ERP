# Producción (Oasis Modulares) — control de tiempos por etapa con QR

Desplegado el 2026-12-08. Migración `20261208200625_om_production_tracking.sql`, prueba SQL `supabase/tests/verify_om_production.sql`.

## Flujo
1. En la ficha del proyecto, pestaña **Producción**, gerencia crea los módulos desde **lo vendido** (líneas de la cotización del proyecto; tipo sugerido por la descripción, con o sin baño) e imprime sus etiquetas QR (`/api/production/labels?project=<id>`).
2. Gerencia o el encargado **asigna** uno o varios operadores a cada módulo (`om_production_assignments`); el operador recibe un aviso en la campana.
3. El operador entra con su usuario (rol `production_operator` cae directo en `/produccion`) y ve **«Mis módulos asignados»**; también puede escanear el QR (`/produccion/m/<token>`). Acciones: **Iniciar**, **Terminar** (pide confirmación), **Unirme** o **Detener** (solo por falta de material, clima o ausencia de personal, con explicación).
4. Al terminar o detener, se avisa a quienes tienen `production.approve` (encargado de obra = rol `foreman`) en la campana **y por correo** (claves `production.stage_finished.review_assigned` y `production.stage_stopped.review_assigned`, que la cola `approval_email_outbox` envía). El operador no recibe correos. El encargado ve primero «Esperan tu V°B°» y **aprueba** (se habilita la siguiente) u **observa** (vuelve al operador; cuenta como retrabajo).
5. `/produccion` muestra la planta (línea de tiempo de etapas con círculos); `/produccion/modulos/<id>` los tiempos por etapa, el registro de marcas y la corrección de horas; `/produccion/configuracion` los tipos y los feriados.

## Decisiones del dueño (2026-12-08)
- Se miden **horas efectivas**: lunes a viernes 9:00–19:00, sin feriados. No se marcan pausas por colación ni descansos.
- Colación de 1,5 h variable: se descuenta solo los días en que el trabajo cruzó completo 13:00–14:00. Un día del procedimiento = 8,5 h.
- Las horas fuera de la jornada no cuentan (se corrigen con motivo si hace falta).
- Tipos, etapas y tiempos estándar: «Procedimiento y Tiempos de Fabricación de Módulos» (A 10,5 · B 6 · C 9 · D 5 días; baño +4).
- QR por módulo; cada operador con su propio teléfono y usuario (rol `production_operator`).

## Diseño
- Se guardan solo marcas con la hora del servidor (`om_production_events`); estado, horas trabajadas, detenidas, espera de V°B° y espera entre etapas se **derivan** (`src/modules/production/domain`). Nada de totales guardados.
- Una corrección anula la marca original (`voided_at`) y crea otra; nada se borra. Auditoría en `audit_logs`.
- Los operadores no leen `om_projects`: el módulo guarda una foto del número y nombre del proyecto.
- Feriados en `om_production_holidays` (cargados dic-2026 y 2027 en días hábiles; revisar cada año, en especial si el 17-09-2027 se declara feriado).
