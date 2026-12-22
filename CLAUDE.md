# Relevo para Claude · 21 de diciembre de 2026

Claude coordina el desarrollo de Silo. Base revisada en 9b2c836. Antes de editar, revisar el estado de Git y leer [la visión y las decisiones](docs/ENCARGOS.md), [el plan técnico](docs/ROADMAP-ASISTENTE.md) y [el estado de los sprints](docs/ROADMAP.md). Actualizar estos documentos al cerrar cada entrega.

## Primer encargo de desarrollo

Estado: en producción desde el 21 de diciembre, con panel y límite mensual. El límite está apagado hasta conocer las causas de fallo de Flash. Detalle en [Sistema](docs/SISTEMA.md).

Los datos propios de la instalación y los pasos privados de despliegue están en CLAUDE.local.md, que no se sube. El repositorio es público: no escribir acá ni en docs nombres, montos, accesos ni suscripciones.

Implementar la telemetría por tarea e intento del Sprint 2.6. Es la primera parte de la etapa 1. El presupuesto y el panel completo vienen después.

1. Revisar src/ai/service.ts, src/ai/usage.ts, las demás llamadas a proveedores, migraciones y pruebas existentes. Enumerar qué rutas cubre el cambio y cuáles quedan pendientes.
2. Crear una migración aditiva. Conservar los totales históricos sin inventar intentos. Propagar un identificador estable de tarea y distinguir cada llamada, incluidos reintentos y modelos alternativos. Evitar doble contabilización en los agregados actuales.
3. Medir duración, resultado final, operación, proveedor, modelo, causa normalizada, tokens y coste estimado cuando se conozcan. No persistir texto de errores crudos, prompts, respuestas, credenciales ni información financiera.
4. Probar localmente con proveedores simulados. Un fallo seguido de éxito da una tarea resuelta y dos intentos. Dos fallos dan una tarea fallida. Probar también concurrencia, consumo desconocido frente a cero y ausencia de datos sensibles.
5. Informar archivos modificados, pruebas ejecutadas, cobertura pendiente y cómo aplicar y revertir la migración. Dejar el despliegue separado del cambio local.

## Límites del relevo

Ellie ya sirve producción. No asumir que el checkout local coincide con el despliegue. Este relevo no activa proveedores, instalaciones, gastos ni cambios remotos. Claude como orquestador del desarrollo y Claude como posible motor de Silo son decisiones distintas. La segunda requiere validar el acceso admitido por el proveedor.

Piloto web integrado con migración 012 y catálogo ficticio. Ver [estado y límites](docs/ENCARGOS.md#piloto-web-integrado). La [consulta y creación demo desde Telegram](docs/ENCARGOS.md#encargos-en-telegram) está en desarrollo local, sin desplegar.
