// Edge Function "asistente": chat para vendedores (y el dueño) con el catálogo y el stock reales de DMATHCELL.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = token ? await db.auth.getUser(token) : { data: { user: null } };
    if (!u?.user) return json({ error: "Inicia sesión para usar el asistente." }, 401);
    const { data: perfil } = await db.from("perfiles").select("rol,tienda_id,vendedor_id").eq("user_id", u.user.id).maybeSingle();
    if (!perfil || !["admin", "vendedor"].includes(perfil.rol)) return json({ error: "Tu usuario no está activo." }, 403);

    const body = await req.json().catch(() => ({}));
    const mensajes = (Array.isArray(body.mensajes) ? body.mensajes : []).slice(-12)
      .filter((m: any) => m && typeof m.texto === "string" && m.texto.trim())
      .map((m: any) => ({ role: m.rol === "model" ? "model" : "user", parts: [{ text: String(m.texto).slice(0, 2000) }] }));
    if (!mensajes.length || mensajes[mensajes.length - 1].role !== "user") return json({ error: "Escribe una pregunta." }, 400);

    const apiKey = Deno.env.get("GEMINI_API_KEY");
    if (!apiKey) return json({ error: "Falta configurar GEMINI_API_KEY en Supabase." }, 500);

    // --- Contexto: catálogo con stock por tienda, tiendas, combos vigentes ---
    const [{ data: inv }, { data: tiendas }, { data: plan }] = await Promise.all([
      db.from("v_inventario").select("codigo,producto,categoria,marca,compatible_con,precio_venta,stock_tienda1,stock_tienda2"),
      db.from("tiendas").select("id,nombre"),
      db.from("contenidos_ia").select("fecha,contenido").order("fecha", { ascending: false }).limit(1),
    ]);
    const nombreTienda = (id: number) => (tiendas || []).find((t: any) => t.id === id)?.nombre || `Tienda ${id}`;
    const catalogo = (inv || []).map((p: any) =>
      `${p.codigo} | ${p.producto} | ${p.categoria} | compatible: ${p.compatible_con || "-"} | S/ ${Number(p.precio_venta).toFixed(2)} | stock ${nombreTienda(1)}: ${p.stock_tienda1} | stock ${nombreTienda(2)}: ${p.stock_tienda2}`
    ).join("\n");
    const combos = plan?.[0]?.contenido ? (plan[0].contenido.split("## Combos recomendados")[1] || "").split("\n## ")[0].slice(0, 2500) : "";

    let extraAdmin = "";
    if (perfil.rol === "admin") {
      const hoy = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Lima" }));
      const iso = (d: Date) => d.toISOString().slice(0, 10);
      const h7 = new Date(hoy); h7.setDate(hoy.getDate() - 6);
      const [{ data: dash }, { data: pred }] = await Promise.all([
        db.rpc("dashboard", { p_desde: iso(h7), p_hasta: iso(hoy), p_tienda: null }),
        db.rpc("prediccion_compras", { p_tienda: null, p_semanas: 4, p_dias_entrega: 7 }),
      ]);
      const compras = (pred?.items || []).filter((i: any) => i.comprar > 0).slice(0, 15)
        .map((i: any) => `${i.producto}: vende ${i.semanal}/semana, stock ${i.stock}, comprar ${i.comprar} (${i.prioridad})`).join("\n");
      extraAdmin = `\n\nDATOS PARA EL DUEÑO (solo si pregunta por ventas o compras):\nÚltimos 7 días: ${JSON.stringify(dash?.kpis || {})}\nTop productos 7 días: ${JSON.stringify((dash?.top_productos || []).slice(0, 5))}\nCompras sugeridas (4 semanas):\n${compras}`;
    }

    const sistema = `Eres el asistente de mostrador de DMATHCELL, tienda de celulares y accesorios con 2 locales en Chiclayo, Perú.
Ayudas a vendedores (muchos son nuevos) a atender rápido y vender más.
Usuario actual: ${perfil.rol === "admin" ? "el dueño (administrador)" : "vendedor de " + (perfil.tienda_id ? nombreTienda(perfil.tienda_id) : "la tienda")}.

Reglas:
- Responde en español peruano, corto y claro (máximo 6 líneas, viñetas si ayuda). Es para leer en mostrador.
- Usa SOLO productos, precios y stock del CATÁLOGO. Si algo no está, dilo y ofrece la alternativa más cercana que sí exista. Nunca inventes.
- Cuando menciones un producto di su precio y si hay stock en la tienda del vendedor; si no hay, indica si hay en la otra tienda.
- Siempre sugiere UN complemento lógico (case → vidrio, vidrio → case, celular/iPhone → case + vidrio + cargador, cargador → cable) o un combo vigente.
- No ofrezcas descuentos fuera de los combos vigentes; si el cliente pide rebaja, sugiere el combo o que consulte al dueño.
- Si preguntan cómo usar la app: Registrar venta → buscar producto → tocar para agregar (todo lo que lleva el cliente en un solo ticket) → elegir pago → Registrar venta.
- Si preguntan cómo ofrecer o cerrar una venta, da una frase corta y natural para decirle al cliente.

COMBOS VIGENTES (del último plan de ventas):
${combos || "No hay combos vigentes."}

CATÁLOGO (código | producto | categoría | compatible | precio | stock por tienda):
${catalogo}${extraAdmin}`;

    const modelos = [...new Set([Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest", "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"])];
    let texto = "", ultimo = "";
    for (const m of modelos) {
      for (let i = 0; i < 2 && !texto; i++) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sistema }] },
            contents: mensajes,
            generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
          }),
        });
        const g = await r.json().catch(() => ({}));
        if (r.ok) texto = (g?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("").trim();
        else {
          ultimo = `Gemini (${m}) ${r.status}: ${g?.error?.message || "error"}`;
          if (r.status === 404) break;
          if (![429, 500, 503].includes(r.status)) return json({ error: ultimo }, 502);
          await new Promise((s) => setTimeout(s, 1500));
        }
      }
      if (texto) break;
    }
    if (!texto) return json({ error: (ultimo || "Sin respuesta") + ". Intenta de nuevo." }, 502);
    return json({ respuesta: texto });
  } catch (err) {
    return json({ error: (err as Error).message || String(err) }, 500);
  }
});
