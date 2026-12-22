# Panel contextual de Silo 3.1

El panel de la cabecera usa la selección de Finanzas, Compras, Proyecto, detalle de Encargos e ítem.

El panel no usa IA, no pide datos a la red y no guarda nada. Cada respuesta es una función local que lee datos que la vista ya cargó.

## API

Tipos en `web/src/lib/contexto.ts`, hook en `web/src/lib/silo.tsx`, botón en `web/src/components/SiloPanel.tsx`.

```ts
useSiloContext(context: SiloContext | null): { ask: (questionId?: string) => void }

type SiloContext = {
  key: string;                       // identidad de la selección
  area: 'personal' | 'work' | 'all'; // ámbito de los datos
  title: string;
  detail?: string;
  questions: readonly SiloQuestion[];
  limits?: readonly string[];        // qué no se puede contestar
};
type SiloQuestion = {
  id: string;
  label: string;
  keywords?: readonly string[];
  answer: () => SiloAnswer | null;   // síncrona, sin efectos ni red
};
type SiloAnswer = {
  text: string;
  facts: readonly [SiloFact, ...SiloFact[]]; // al menos un dato
  source: string;                    // sin punto final
  note?: string;
};
type SiloFact = { label: string; value: string; href?: string }; // href solo '#…'
```

- `ask()` abre el panel. `ask('id')` lo abre y hace esa pregunta. `<SiloAskButton onAsk={() => ask('id')}>` es el botón para ponerlo junto a la selección.
- `answer` devuelve null si faltan datos. El panel dice entonces que no alcanzan. También descarta respuestas sin datos o sin fuente, y las que lanzan un error.
- No hace falta `useMemo`. El hook registra en cada render y las respuestas visibles se recalculan con los datos nuevos.
- `useSiloPanel` es solo para el shell. Usarlo en una vista que registra contexto provoca renders sin fin.

## Reglas para las vistas

1. Llamar al hook siempre, antes de cualquier `return` condicional. Pasar null si no hay datos.
2. Pasar null también si los datos son de otra selección. `useAsync` y `usePagedItems` conservan lo anterior mientras recargan: comprobar que coincida, por ejemplo `data.month === month`.
3. `key` incluye todo lo que cambia el significado de la respuesta: mes, categoría, filtro, producto. No incluir datos que cambian al recargar.
4. `area` es el ámbito de los datos, no el del filtro. Finanzas y Compras son siempre `personal`. Un proyecto o un ítem usa su propio `scope`.
5. Un registro por vista. Si un componente que se monta después registra otro, gana el último. Al desmontarse vuelve el anterior.
6. No afirmar causas que los datos no muestran. Decir en `limits` o `note` qué falta.
7. No llamar a `ask` desde un modal de la vista: el panel queda detrás. Cerrarlo antes.

## Aislamiento

| Cambio | Efecto |
|---|---|
| Ámbito | Se cierra el panel y se borra la conversación. |
| Ruta | Se borra la conversación. En lateral modal u hoja, además se cierra. |
| Selección (`key`) o contexto null | Se borra la conversación. No vuelve al regresar. |
| Cierre de sesión o recarga | Se desmonta todo. Nada queda en el almacenamiento del navegador. |

Cerrar y abrir el panel sin cambiar nada conserva la conversación. Si el `area` del contexto no entra en el ámbito activo, el panel lo bloquea sin mostrar título ni datos y ofrece cambiar de ámbito. Un registro hecho para otra ruta u otro ámbito se ignora.

## Contexto disponible sin registrar nada

| Vista | Qué responde |
|---|---|
| Proyecto activo | Tareas abiertas, notas y docs, según los conteos del menú. |
| Asistente, Hoy, Actividad, Tareas, Memoria, Mapa, Revisar, Semanal | Proyectos del ámbito con más tareas abiertas. |
| Finanzas, Compras, lista de Encargos, Buscar, proyecto archivado | Nada. Avisa que la vista todavía no comparte datos. |

## Contexto registrado

Los constructores están en `web/src/lib/contextos.ts`.

| Selección | Qué responde |
|---|---|
| Proyecto, tareas abiertas | Vencidas, próximas y de prioridad alta. |
| Proyecto, notas y docs | Últimos cambios. |
| Encargo abierto | Estado, pasos que faltan y opción más barata si hay resultado. |
| Ítem | Casillas pendientes, fecha y relacionados. |

El área es siempre la de la selección. Los elementos de otro ámbito no se muestran: a lo sumo se cuentan en la nota. Las respuestas usan lo ya cargado y avisan si la lista está incompleta. El ítem usa la versión guardada, no el borrador del editor.

## Finanzas y Compras

Los contextos están en `web/src/lib/finanzas.ts` y `web/src/lib/compras.ts`. Los períodos, en `web/src/lib/periodos.ts`. Los ejemplos de más abajo son versiones reducidas.

| Selección | Qué responde |
|---|---|
| Finanzas, mes o categoría | Variación contra el mes anterior, categorías que más cambiaron, gastos más grandes y presupuesto. |
| Finanzas, otras pestañas | Cuotas próximas, cartera por plataforma o tipo, y disponible por cuenta. |
| Compras, lista o producto | Total estimado, pendiente, presupuesto, tienda más barata y último precio de ticket. |
| Compras, otras pestañas | Precios viejos del catálogo, faltantes de despensa y compras del mes contra el anterior. |

- Un mes en curso se compara hasta el mismo día del anterior. Si el anterior es más corto, se usa completo. Un mes futuro no se compara.
- Para comparar por categoría, Finanzas pide los gastos de los dos meses a la API existente. Si el detalle no suma lo mismo que el resumen, o el mes anterior no tiene gastos, no compara y dice el motivo.
- Los gastos no incluyen pendientes, transferencias ni pagos de tarjeta. Los dólares usan el tipo de cambio guardado.
- Los productos se comparan por kilo, litro o unidad, entre tiendas activas y con la misma unidad. Se respeta el comercio fijo. El envío no entra en la comparación de un producto.

Configuración es un diálogo modal, así que no registra contexto.

## Ejemplo: Finanzas

En `Finanzas()`, después de los `useAsync` y antes de `if (isWorkScope)`. La API trae totales por mes, pero categorías solo del mes elegido. Por eso no se puede decir qué categoría explica la diferencia.

```tsx
const current = !isWorkScope && data?.month === month ? data : null;
const { ask } = useSiloContext(current ? finanzasContext(current) : null);
// En la vista: <SiloAskButton onAsk={() => ask('variacion')}>¿Gasté más que el mes anterior?</SiloAskButton>

function finanzasContext(d: FinanzasOverview): SiloContext {
  return {
    key: `resumen:${d.month}`,
    area: 'personal',
    title: d.month,
    detail: 'Todos los gastos',
    limits: ['Tengo categorías solo del mes elegido, así que no puedo decir cuál explica un cambio.'],
    questions: [
      {
        id: 'variacion',
        label: '¿Gasté más que el mes anterior?',
        keywords: ['gasto', 'diferencia', 'comparar', 'aumento'],
        answer: () => {
          const [prev, now] = d.history.slice(-2);
          // Cero puede ser un mes sin cargar: no alcanza para comparar.
          if (!prev || now?.month !== d.month || prev.expense_ars <= 0) return null;
          const diff = now.expense_ars - prev.expense_ars;
          return {
            text: diff === 0 ? 'Gastaste lo mismo.' : `Gastaste ${fmtArs(Math.abs(diff))} ${diff > 0 ? 'más' : 'menos'} que en ${prev.month}.`,
            facts: [
              { label: now.month, value: fmtArs(now.expense_ars) },
              { label: prev.month, value: fmtArs(prev.expense_ars) },
            ],
            source: 'Movimientos cargados en Finanzas',
            note: `Datos hasta el ${d.cutoff_date}. Un mes en curso está incompleto.`,
          };
        },
      },
      {
        id: 'categorias',
        label: '¿En qué categorías gasté más?',
        keywords: ['categoría', 'rubro'],
        answer: () => {
          const [first, ...rest] = d.categories
            .filter((c) => c.spent_ars > 0)
            .slice(0, 3)
            .map((c) => ({ label: c.category, value: fmtArs(c.spent_ars) }));
          return first ? { text: `La mayor es ${first.label}.`, facts: [first, ...rest], source: 'Categorías del mes en Finanzas' } : null;
        },
      },
    ],
  };
}
```

Si se agrega selección por categoría, sumarla a `key` y a `detail`.

## Ejemplo: Compras

En `Compras()`, antes de `if (isWorkScope)`. Usa la comparación que ya calcula la API, con envíos y precios faltantes.

```tsx
const { ask } = useSiloContext(!isWorkScope && data ? listaContext(data) : null);

function listaContext(d: ComprasOverview): SiloContext {
  const { best, missing } = d.list.comparison;
  return {
    key: 'lista',
    area: 'personal',
    title: 'Lista de compras',
    detail: `${d.summary.listItems} productos`,
    limits: ['Uso los precios guardados. No consulto las tiendas.'],
    questions: [
      {
        id: 'mas-barato',
        label: '¿Dónde me sale más barata la lista?',
        keywords: ['tienda', 'barato', 'precio', 'conviene', 'comprar'],
        answer: () => {
          if (!best?.feasible) return null;
          const warnings = [
            missing.length ? `Faltan precios de ${missing.length} productos.` : '',
            d.list.staleCount ? `${d.list.staleCount} precios son viejos.` : '',
            ...best.warnings,
          ].filter(Boolean);
          return {
            text: `La opción más barata es ${best.label}.`,
            facts: [
              { label: 'Total estimado', value: money(best.total) },
              { label: 'Envío incluido', value: money(best.shipping) },
            ],
            source: 'Comparación de la lista en Compras',
            ...(warnings.length ? { note: warnings.join(' ') } : {}),
          };
        },
      },
    ],
  };
}
```

Para un producto, usar `key: \`producto:${id}\`` y comparar `per_base` con la misma `base_unit`. Comparar `price` mezcla tamaños de envase.

## Ejemplo: Proyecto

En `TasksTab`, que conoce las tareas cargadas. Al salir de la pestaña vuelve el contexto base del proyecto.

```tsx
const { ask } = useSiloContext(!done && !paged.loading && !paged.error && paged.items ? tareasContext(project, paged) : null);

function tareasContext(p: Project, paged: PagedItems): SiloContext {
  const items = paged.items ?? [];
  return {
    key: `proyecto:${p.id}:tareas-abiertas`,
    area: p.scope,
    title: p.name,
    detail: 'Tareas abiertas',
    questions: [
      {
        id: 'vencidas',
        label: '¿Qué tareas están vencidas?',
        keywords: ['atrasadas', 'vencieron', 'pendientes'],
        answer: () => {
          if (!items.length) return null;
          const late = items.filter((i) => i.due_at && new Date(i.due_at).getTime() < Date.now());
          const [first, ...rest] = late.slice(0, 5).map((i) => ({ label: i.title, value: formatWhen(i.due_at), href: `#item/${i.id}` }));
          return {
            text: first ? `Hay ${late.length} vencidas entre las tareas cargadas.` : 'Ninguna de las tareas cargadas está vencida.',
            facts: first ? [first, ...rest] : [{ label: 'Tareas revisadas', value: String(items.length) }],
            source: 'Tareas del proyecto en Silo',
            ...(paged.hasMore ? { note: `Revisé ${items.length} de ${paged.total}.` } : {}),
          };
        },
      },
    ],
  };
}
```

Con el filtro de fechas activo, incluir los valores de `dates.params` en `key` y nombrar el filtro en `detail`. `paged.loading` también es true al refrescar, así que volver a la pestaña del navegador reinicia esta conversación.

## Navegación

Tareas y Encargos pasan a ser pestañas de Actividad. El menú muestra Espacios (Finanzas y Compras) y Proyectos, sin repetir vistas. En Trabajo no hay espacios. Los enlaces y los atajos 0 a 9 siguen iguales. En `navigation.ts`, `spacesFor` reemplaza a `accessesFor` y `allViews` da todas las vistas del ámbito.

En móvil, el silencio de avisos pasa de la cabecera al menú Más para dejar lugar al botón Silo.

## Presentación y accesibilidad

- Desde 1280 px es una columna fija y la vista sigue usable. Entre 768 y 1279 px es un lateral modal. Debajo de 768 px es una hoja inferior modal.
- El foco entra al abrir y vuelve al botón al cerrar. Esc cierra. En modo modal, Tab no sale del panel.
- La página de ítem tiene cabecera propia, así que ahí el botón es flotante.

## Límites

- El texto libre se compara por palabras con las preguntas sugeridas. No interpreta. Ante la duda no contesta y remite a las sugeridas.
- No hay historial ni acciones: el panel solo lee.
- El contador de Revisar es global, por eso no se usa en el panel.
