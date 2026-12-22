# Claude · Orquestación de Silo

Relevo del 21 de diciembre de 2026. Coordinás el desarrollo, la revisión y la integración. La incorporación de Claude como proveedor dentro de Silo sigue pendiente de validación.

## Antes de asignar trabajo

1. Revisá git status -sb, git log -5 --oneline y la rama remota. La base de este relevo es encargos-piloto, interfaz 819276b. No supongas que main o el servidor tienen el mismo código.
2. Leé el [estado y la próxima entrega](docs/ROADMAP.md#estado-actual), el [plan operativo](docs/ROADMAP-ASISTENTE.md#próxima-entrega-propuesta) y los [contratos de Encargos](docs/ENCARGOS.md). La telemetría ya está hecha.
3. Si existe, leé CLAUDE.local.md para operaciones de esta instalación. Es privado e ignorado por Git. El repositorio es público. No publicar credenciales, datos personales, montos propios, rutas locales ni ramas de respaldo. Los prototipos locales no se versionan.
4. Usá la [guía visual](docs/UI-31.md) y el [panel contextual](docs/CONTEXTO-31.md). Preservá Asistente, Hoy, Actividad y Memoria. Cada encargo tiene un único detalle. Evitá sumar menús, colas o historiales paralelos.

## Cómo coordinar

La preferencia de trabajo es que Claude reparta la implementación y revise el resultado. Para trabajo paralelo, usar dos Opus 5.6 y un Gemini Hydrogen, los tres en Medium, si están disponibles. Partir del mismo commit en ramas aisladas. Acordar contratos y archivos antes de empezar. Cada agente entrega un commit local, pruebas y límites. Centralizar integración, publicación y despliegue. No asignar el mismo archivo a dos agentes sin definir quién integra.

## Cierre de cada entrega

- Revisar diffs y migraciones. Probar cambios de ámbito y perfil, datos privados, permisos, errores y reintentos. Usar proveedores simulados y una base descartable propia. Verificar puerto e identidad de la base antes de escribir.
- Ejecutar en orden pnpm typecheck, pnpm build y pnpm test con SILO_TEST_DATABASE_URL. Sin esa variable se omiten pruebas. Para cambios web correr la [auditoría](tools/ui-audit/README.md) en ambos temas. Distinguir comprobaciones simuladas de pruebas reales.
- Informar qué quedó en Git, qué se activó, qué sigue pendiente y cómo revertir. Actualizar los dos roadmaps. Un commit publicado no prueba que se haya desplegado su backend.
- Antes de desplegar, comparar con la imagen activa, preservar ajustes privados, guardar respaldo e imagen anterior, ensayar migraciones en una copia aislada y comprobar salud, reinicios y flujo afectado. Ver [Sistema](docs/SISTEMA.md). No ampliar permisos, gastos o escrituras externas por el solo hecho de integrar código.
