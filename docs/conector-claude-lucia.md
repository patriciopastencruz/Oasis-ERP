# Conector de Claude para el WhatsApp de Lucía

Servidor MCP remoto dentro del ERP: `https://www.oasis-erp.cl/api/mcp/lucia`.

- **Lee** los chats y mensajes de Lucía guardados en el ERP, con los permisos y RLS de la persona conectada.
- **Propone** respuestas (`lucia_connector_replies`). No las envía: se aprueban en `/chats/aprobar`.

| Herramienta | Qué hace |
| --- | --- |
| `listar_chats` | Chats por filtro (activos, sin responder, revisión, cerrados) o búsqueda |
| `leer_chat` | Mensajes de un chat, paginados |
| `proponer_respuesta` | Guarda una propuesta; reemplaza la pendiente del mismo chat |
| `ver_respuestas` | Estado de las propuestas (pendiente, enviada, descartada…) |

## Seguridad

- Inicio de sesión con el servidor OAuth 2.1 de Supabase Auth; no hay autenticación propia ni claves compartidas.
- Solo entra quien figura en `lucia_connector_access` y tiene `lucia.inbox.view` y `lucia.inbox.reply`. Se cambia por SQL.
- Los tokens OAuth llevan `client_id`. `lucia_conversation_for_reply` los rechaza, así que desde una aplicación conectada no se puede enviar aunque la persona tenga permiso. Toda función nueva que envíe a clientes debe pasar por ahí.
- El token OAuth de Supabase no se limita a Lucía: para el resto de las tablas vale lo que permita RLS a esa persona. El conector solo expone las cuatro herramientas. No registrar otros clientes OAuth sin revisar esto.

## Configuración (una vez)

1. Supabase → Authentication → URL Configuration: **Site URL** `https://www.oasis-erp.cl`.
2. Supabase → Authentication → OAuth Server: activar, **Authorization Path** `/oauth/consent`, registro dinámico **apagado**.
3. Supabase → Authentication → OAuth Apps: crear el cliente `Claude` con redirección `https://claude.ai/api/mcp/auth_callback`.
4. Claude → Configuración → Conectores → Agregar conector personalizado: URL del servidor y, en opciones avanzadas, el Client ID y el secreto.

Para cortar el acceso: quitar el conector en Claude, borrar la fila de `lucia_connector_access` o eliminar el cliente OAuth en Supabase.

Prueba de base: `supabase/tests/verify_lucia_claude_connector.sql` (no deja datos).
