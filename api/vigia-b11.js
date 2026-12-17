// Vigía de la B-11: avisa por Telegram cuando se despacha una unidad de la
// Compañía B-11.
//
// cron-job.org llama a este servicio una vez por minuto:
//   https://<tu-sitio>/api/vigia-b11?clave=<VIGIA_CLAVE>
//
// Cómo decide qué es "nuevo" (sin base de datos): en cada llamada revisa las
// unidades B-11 despachadas durante el minuto de reloj ANTERIOR (por ejemplo,
// si se llama a las 22:43:05, revisa de 22:42:00 a 22:42:59). Como el cron
// corre una vez por minuto, cada minuto se revisa una sola vez: no hay avisos
// repetidos. Si una llamada falla, los despachos de ese minuto no se avisan.
//
// Variables de entorno (en Vercel):
//   BOMBEROS_EMERGENCIAS_API_KEY  clave de la API oficial (ya existe)
//   TELEGRAM_BOT_TOKEN            token que da @BotFather
//   TELEGRAM_CHAT_ID              chat(s) donde llegan los avisos; varios separados
//                                 por comas (ej. chat personal y grupo: 123,-100456)
//   VIGIA_CLAVE                   clave secreta para que nadie más lo llame
//
// Pruebas:
//   ?clave=...&seco=1    no envía nada: muestra qué mensajes mandaría
//   ?clave=...&prueba=1  envía a Telegram la última emergencia de la B-11,
//                        sin importar la hora (para comprobar que llega)

const API_URL = "https://api.bomberosperu.gob.pe:9443/wsEmergencias/api/v1/GetEmergenciesLatest";

// Unidades de la B-11: M11-1, M11-5, MED11-3, CIST-11, RES-11, RESLIG-11,
// PLT-11, ELEC-11, UVM-11… Ninguna unidad de otra compañía cumple este patrón
// (verificado con la lista oficial del SGO).
const ES_B11 = /^[A-Z]+-?11(-\d+)?$/;

const LIMA_OFFSET = "-05:00"; // Perú no tiene horario de verano

// "2026-12-13 22:42:21.077" (hora de Lima) -> Date
function fechaLima(texto) {
  if (!texto) return null;
  const d = new Date(texto.trim().replace(" ", "T") + LIMA_OFFSET);
  return isNaN(d) ? null : d;
}

function horaLima(fecha) {
  return fecha.toLocaleTimeString("es-PE", { timeZone: "America/Lima", hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function direccion(item) {
  return [item.address, item.address_number ? `Nro. ${item.address_number}` : null, item.reference_emergency, item.district]
    .filter((p) => p && String(p).trim())
    .join(" - ");
}

// Arma el mensaje de Telegram para una emergencia y sus unidades B-11 nuevas.
function armarMensaje(item, unidadesB11) {
  const todas = (item.vehicles || []).map((v) => v.nickname).filter(Boolean);
  const salida = fechaLima(unidadesB11[0].date_dispatch);
  const texto = [
    `🚒 <b>B-11 despachada</b> — ${escapeHtml(unidadesB11.map((v) => v.nickname).join(", "))}`,
    `<b>${escapeHtml(item.type_emergency_full || item.type_emergency || "Emergencia")}</b>`,
    `📍 ${escapeHtml(direccion(item) || "Sin dirección")}`,
    `🕒 ${salida ? horaLima(salida) : "—"} · Parte ${escapeHtml(item.part_number || "—")}`,
    todas.length > unidadesB11.length ? `🚨 Unidades: ${escapeHtml(todas.join(", "))}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  // La API trae latitude/longitude invertidos (igual que en emergencias-oficial.js).
  const lat = item.longitude;
  const lon = item.latitude;
  const botones = lat && lon
    ? [[
        { text: "Waze", url: `https://waze.com/ul?ll=${lat},${lon}&navigate=yes` },
        { text: "Google Maps", url: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}` },
      ]]
    : null;

  return { texto, botones };
}

function chatsDestino() {
  return (process.env.TELEGRAM_CHAT_ID || "").split(",").map((c) => c.trim()).filter(Boolean);
}

async function enviarTelegram({ texto, botones }, chatId) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: texto,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(botones ? { reply_markup: { inline_keyboard: botones } } : {}),
    }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram (chat ${chatId}): ${data.description || res.status}`);
}

export default async function handler(req, res) {
  const { clave, seco, prueba } = req.query || {};

  if (!process.env.VIGIA_CLAVE || clave !== process.env.VIGIA_CLAVE) {
    return res.status(401).json({ ok: false, error: "Clave incorrecta" });
  }
  const apiKey = process.env.BOMBEROS_EMERGENCIAS_API_KEY;
  const enviar = !seco;
  if (!apiKey || (enviar && (!process.env.TELEGRAM_BOT_TOKEN || !chatsDestino().length))) {
    return res.status(500).json({ ok: false, error: "Faltan variables de entorno" });
  }

  // Minuto anterior completo: [inicio, fin)
  const ahora = Date.now();
  const fin = Math.floor(ahora / 60000) * 60000;
  const inicio = fin - 60000;

  let items;
  try {
    const r = await fetch(`${API_URL}?apikey=${encodeURIComponent(apiKey)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`API oficial respondió ${r.status}`);
    items = (await r.json()).data || [];
  } catch (err) {
    // Responder 500 hace que cron-job.org marque la falla (y avise por correo si se configura).
    console.error("Vigía B-11: no se pudo consultar la API:", err.message);
    return res.status(500).json({ ok: false, error: "No se pudo consultar la API oficial" });
  }

  const avisos = [];
  for (const item of items) {
    const b11 = (item.vehicles || []).filter((v) => ES_B11.test((v.nickname || "").trim()));
    if (!b11.length) continue;

    if (prueba) {
      // Modo prueba: solo la emergencia B-11 más reciente (la lista viene de la más nueva a la más vieja).
      avisos.push(armarMensaje(item, b11));
      break;
    }

    const nuevas = b11.filter((v) => {
      const t = fechaLima(v.date_dispatch)?.getTime();
      return t != null && t >= inicio && t < fin;
    });
    if (nuevas.length) avisos.push(armarMensaje(item, nuevas));
  }

  // Cada aviso va a todos los chats; si uno falla, los demás igual lo reciben.
  const errores = [];
  let enviados = 0;
  if (enviar) {
    for (const aviso of avisos) {
      for (const chatId of chatsDestino()) {
        try {
          await enviarTelegram(aviso, chatId);
          enviados++;
        } catch (err) {
          console.error("Vigía B-11:", err.message);
          errores.push(err.message);
        }
      }
    }
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(errores.length ? 502 : 200).json({
    ok: errores.length === 0,
    revisado: { desde: new Date(inicio).toISOString(), hasta: new Date(fin).toISOString() },
    avisos: avisos.length,
    enviados,
    ...(seco ? { mensajes: avisos } : {}),
    ...(errores.length ? { errores } : {}),
  });
}
