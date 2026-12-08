# DMATHCELL · Ventas, inventario e IA

Aplicación web para las tiendas de accesorios DMATHCELL (Chiclayo). Trabajo final del curso de IA aplicada a negocios, Universidad del Pacífico.

## Qué hace

| Módulo | Quién lo usa | Qué hace |
|---|---|---|
| Registrar venta | Vendedores y administrador | Un ticket por cliente con varios productos, precio editable para combos, método de pago. Descuenta stock y avisa si queda poco. |
| Dashboard | Administrador | Ventas, margen, clientes, ticket promedio, productos por cliente, ventas por día, categoría, hora, día de la semana, tienda y método de pago; top y menos vendidos, ranking de vendedores, qué se compra junto y alertas de stock. Botón Actualizar y Exportar a Excel. |
| Inventario | Administrador | Ver stock por tienda, descargar el inventario en Excel y volver a subirlo después de contar. |
| Predicción y compras | Administrador | Pronóstico de ventas por producto (promedio semanal ponderado 60/40 de las últimas 8 semanas), semanas de stock, stock de seguridad según días de entrega, cantidad a comprar, inversión y orden de compra en Excel. Detecta exceso de stock. |
| Asistente | Vendedores y administrador | Chat con Gemini que conoce el catálogo, precios, stock por tienda y combos vigentes. Sugiere siempre un complemento. Al dueño también le responde sobre ventas y compras. |
| Plan de ventas IA | Administrador | Gemini analiza los últimos 30 días y propone combos, acciones para productos lentos, plan de la semana y 3 guiones de video. Se genera solo lunes, miércoles y viernes a las 7:00 a. m. y también con el botón "Generar plan ahora". |
| Simulador de impacto | Administrador | En el dashboard: cuánto margen extra se gana al mes y al año si sube la cantidad de productos por cliente. |
| Usuarios | Administrador | Aprobar usuarios nuevos, asignar rol, tienda y vendedor; agregar vendedores. |

## Arquitectura

```
GitHub (código)  →  Render (publica public/index.html)  →  navegador
                                                              ↕
                                       Supabase (base de datos + login + función IA)
                                                              ↕
                                                     Gemini (texto del plan)
```

- **Supabase**: tablas `productos`, `stock`, `tiendas`, `vendedores`, `tickets`, `detalle_ticket`, `movimientos`, `contenidos_ia`, `perfiles`. Seguridad por filas (RLS): los vendedores solo pueden registrar ventas; todo lo demás es del administrador.
- **Funciones SQL**: `registrar_venta`, `importar_inventario`, `exportar_ventas`, `dashboard` (filtro datos reales / demo), `prediccion_compras`.
- **Edge Function** `asistente` (`supabase/functions/asistente/index.ts`): chat de mostrador con el stock en vivo.
- **Edge Function** `plan-ventas` (`supabase/functions/plan-ventas/index.ts`): arma el resumen de ventas y llama a Gemini. La clave de Gemini se guarda como secreto `GEMINI_API_KEY` en Supabase, nunca en el código.
- **Tarea programada** (pg_cron): lunes, miércoles y viernes 12:00 UTC (7:00 Lima).

## Datos de prueba

El catálogo (56 productos) y las ventas de septiembre a diciembre de 2026 son **ficticios**, solo para la demostración. Las ventas registradas desde la app (desde el 3 de diciembre) son reales y se pueden filtrar en el dashboard con "Solo ventas reales".
