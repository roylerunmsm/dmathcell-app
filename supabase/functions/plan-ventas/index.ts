// Edge Function: analiza las ventas de DMATHCELL y genera un plan de ventas + guiones de video con Gemini.
// Llamadas permitidas:
//   - Desde la app, por un usuario con rol "admin" (origen manual).
//   - Desde la tarea programada (origen "programado"), como máximo una vez cada 20 horas.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false },
    });
    const body = await req.json().catch(() => ({}));

    // --- ¿Quién llama? ---
    let origen: "manual" | "programado" = "programado";
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = token ? await db.auth.getUser(token) : { data: { user: null } };
    if (u?.user) {
      const { data: p } = await db.from("perfiles").select("rol").eq("user_id", u.user.id).maybeSingle();
      if (p?.rol !== "admin") return json({ error: "Solo el administrador puede generar el plan." }, 403);
      origen = "manual";
    } else {
      if (body?.origen !== "programado") return json({ error: "No autorizado." }, 401);
      const desde = new Date(Date.now() - 20 * 3600 * 1000).toISOString();
      const { count } = await db.from("contenidos_ia").select("id", { count: "exact", head: true })
        .eq("origen", "programado").gte("fecha", desde);
      if ((count || 0) > 0) return json({ ok: true, omitido: "Ya se generó un plan programado en las últimas 20 horas." });
    }

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return json({ error: "Falta configurar la clave GEMINI_API_KEY en Supabase (Edge Functions → Secrets)." }, 500);
    const modelo = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";

    // --- Datos: últimos 30 días (hora de Lima) ---
    const hoy = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Lima" }));
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const hace30 = new Date(hoy); hace30.setDate(hoy.getDate() - 29);
    const { data: dash, error: e1 } = await db.rpc("dashboard", { p_desde: iso(hace30), p_hasta: iso(hoy), p_tienda: null });
    if (e1) throw e1;
    const { data: inv, error: e2 } = await db.from("v_inventario")
      .select("codigo,producto,categoria,compatible_con,precio_costo,precio_venta,stock_total,stock_minimo");
    if (e2) throw e2;
    const { data: pred } = await db.rpc("prediccion_compras", { p_tienda: null, p_semanas: 4, p_dias_entrega: 7 });
    const compras = (pred?.items || []).filter((i: any) => i.comprar > 0 || ["Exceso", "Sin ventas"].includes(i.prioridad)).slice(0, 25)
      .map((i: any) => ({ producto: i.producto, vende_por_semana: i.semanal, stock: i.stock, semanas_de_stock: i.cobertura, comprar: i.comprar, prioridad: i.prioridad, costo: i.precio_costo }));

    const dias = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
    const resumen = {
      fecha_hoy: iso(hoy),
      periodo: `${iso(hace30)} a ${iso(hoy)}`,
      kpis: dash.kpis,
      ventas_por_tienda: dash.por_tienda,
      ventas_por_categoria: dash.por_categoria,
      top_10_productos: dash.top_productos,
      menos_vendidos_con_stock: dash.menos_vendidos,
      categorias_que_se_compran_juntas: dash.combos_frecuentes,
      vendedores: dash.por_vendedor,
      clientes_por_dia_semana: (dash.por_dia_semana || []).map((x: any) => ({ dia: dias[x.dow], clientes: x.clientes })),
      clientes_por_hora: dash.por_hora,
      alertas_stock: dash.alertas_stock,
      catalogo: inv,
      prediccion_compras_4_semanas: compras,
    };

    const prompt = `Eres el asesor comercial de DMATHCELL, una tienda de accesorios y celulares con 2 locales en Chiclayo, Perú.
Analiza los datos de ventas de los últimos 30 días (JSON abajo, montos en soles) y escribe un plan práctico para el dueño.

Reglas:
- Escribe en español peruano, claro y directo. Usa Markdown simple: títulos con ##, viñetas con "-", negritas con **.
- Usa SOLO productos y números que estén en los datos. No inventes productos ni cifras.
- Para cada combo calcula el precio normal (suma de precios de venta), propone un precio combo con 8% a 15% de descuento redondeado, y verifica que el combo siga ganando al menos 35% sobre el costo. Muestra precio normal, precio combo y ganancia del combo.
- Prioriza: combos con los más vendidos y lo que se compra junto; mover productos lentos con mucho stock; aprovechar los días y horas con más clientes; fechas comerciales cercanas a la fecha de hoy (${iso(hoy)}).
- Sé concreto: qué hacer, quién lo hace y cuándo.
- NO promociones en combos ni videos productos que aparezcan en alertas_stock o con stock_total menor o igual a stock_minimo: para esos solo recomienda reponer.

Estructura obligatoria:
## Diagnóstico rápido
(4-5 viñetas con los hallazgos más importantes y su número)
## Combos recomendados
(3 combos)
## Productos lentos: qué hacer
(3-4 productos, una acción concreta para cada uno)
## Plan de la semana
(5 acciones numeradas, con día sugerido y responsable: dueño o vendedores)
## Frase para que las vendedoras ofrezcan más
(2 frases cortas de venta cruzada para decir en mostrador)
## Guiones de video (TikTok / Reels / Facebook)
Tres guiones: uno para lunes, uno para miércoles y uno para viernes. Cada guion con: **Producto o combo**, **Gancho (primeros 3 segundos)**, **Qué se muestra en cámara**, **Texto hablado** (máximo 60 palabras), **Llamado a la acción**, **Texto en pantalla** y **Hashtags** (5).
## Compras sugeridas
(usa prediccion_compras_4_semanas: lista los urgentes y pronto con cantidad e inversión aproximada, y menciona 1-2 productos con exceso de stock que NO conviene comprar)
## Qué medir la próxima semana
(3 indicadores del dashboard y la meta)

DATOS:
${JSON.stringify(resumen)}`;

    // Si un modelo está saturado (429/503/500), reintenta y luego prueba el siguiente modelo.
    const modelos = [...new Set([modelo, "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"])];
    let texto = "", usado = "", ultimoError = "";
    for (const m of modelos) {
      for (let intento = 0; intento < 2 && !texto; intento++) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.6, maxOutputTokens: 8192 },
          }),
        });
        const g = await r.json().catch(() => ({}));
        if (r.ok) {
          texto = (g?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("").trim();
          usado = m;
          if (!texto) ultimoError = "Gemini no devolvió texto.";
        } else {
          ultimoError = `Gemini (${m}) respondió ${r.status}: ${g?.error?.message || "error desconocido"}`;
          if (r.status === 404) break; // modelo no disponible para esta clave: pasar al siguiente
          if (![429, 500, 503].includes(r.status)) return json({ error: ultimoError }, 502);
          await new Promise((s) => setTimeout(s, 2500));
        }
      }
      if (texto) break;
    }
    if (!texto) return json({ error: ultimoError + " Intenta de nuevo en unos minutos." }, 502);

    const { error: e3 } = await db.from("contenidos_ia").insert({ origen, contenido: texto, modelo: usado });
    if (e3) throw e3;
    return json({ ok: true, origen, contenido: texto });
  } catch (err) {
    return json({ error: (err as Error).message || String(err) }, 500);
  }
});
