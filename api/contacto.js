/**
 * api/contacto.js — Función serverless de Vercel que recibe el formulario de contacto
 * del portafolio y lo reenvía por Telegram al chat de Carlos.
 *
 * Variables de entorno (se configuran en Vercel, NUNCA en el código):
 *   TELEGRAM_BOT_TOKEN  token del bot del portafolio (lo da @BotFather)
 *   TELEGRAM_CHAT_ID    chat_id de Carlos (a quién se le entrega el mensaje)
 *
 * Petición: POST JSON { name, email, message, website }
 *   - `website` es un campo trampa (honeypot): oculto para personas, lo llenan los bots.
 * Respuestas: 200 {ok:true} | 400 datos inválidos | 405 método | 429 muchos envíos | 500 error.
 */

// Límites de tamaño para que nadie use el formulario para mandar basura enorme
const MAX_NOMBRE = 100;
const MAX_CORREO = 150;
const MAX_MENSAJE = 2000;

// Límite de envíos por IP: MAX_ENVIOS cada VENTANA_MS (en memoria; se reinicia con la instancia,
// así que es una defensa básica contra repeticiones, no un candado absoluto)
const MAX_ENVIOS = 3;
const VENTANA_MS = 10 * 60 * 1000;
const envios = new Map();

/**
 * Registra un envío de esta IP y dice si todavía está dentro del límite.
 *
 * @param {string} ip dirección del visitante.
 * @returns {boolean} true si puede enviar; false si ya superó el límite.
 */
function dentroDelLimite(ip) {
  const ahora = Date.now();
  // Se conservan solo los envíos de esta IP que caen dentro de la ventana de tiempo
  const recientes = (envios.get(ip) || []).filter((t) => ahora - t < VENTANA_MS);
  if (recientes.length >= MAX_ENVIOS) {
    envios.set(ip, recientes);
    return false;
  }
  recientes.push(ahora);
  envios.set(ip, recientes);
  return true;
}

/**
 * Escapa los caracteres especiales de HTML para el parse_mode "HTML" de Telegram,
 * de modo que un mensaje con <b> o <a> se muestre como texto y no como formato.
 *
 * @param {string} texto texto escrito por el visitante.
 * @returns {string} texto seguro.
 */
function escapar(texto) {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Manejador de la ruta /api/contacto.
 *
 * @param {import('http').IncomingMessage & {body?: any}} req petición (Vercel ya parsea el JSON).
 * @param {import('http').ServerResponse & {status: Function, json: Function}} res respuesta.
 * @returns {Promise<void>}
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Método no permitido' });
  }

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    // Sin configuración no se puede entregar el mensaje: se avisa sin revelar detalles
    return res.status(500).json({ ok: false, error: 'Servicio no configurado' });
  }

  const cuerpo = req.body && typeof req.body === 'object' ? req.body : {};

  // Campo trampa lleno = bot. Se responde "ok" para no darle pistas, pero no se envía nada
  if (cuerpo.website) {
    return res.status(200).json({ ok: true });
  }

  const nombre = String(cuerpo.name || '').trim();
  const correo = String(cuerpo.email || '').trim();
  const mensaje = String(cuerpo.message || '').trim();

  // Validación: campos obligatorios, correo con forma válida y longitudes máximas
  const correoValido = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo);
  if (!nombre || !mensaje || !correoValido
      || nombre.length > MAX_NOMBRE || correo.length > MAX_CORREO || mensaje.length > MAX_MENSAJE) {
    return res.status(400).json({ ok: false, error: 'Datos inválidos' });
  }

  // IP real del visitante: Vercel la pone en x-forwarded-for (la primera es la del cliente)
  const ip = String(req.headers['x-forwarded-for'] || 'desconocida').split(',')[0].trim();
  if (!dentroDelLimite(ip)) {
    return res.status(429).json({ ok: false, error: 'Demasiados mensajes, intenta más tarde' });
  }

  // Texto que le llega a Carlos por Telegram (la IP no se incluye: no se guarda ni se envía)
  const texto =
    '📬 <b>Mensaje desde el portafolio</b>\n\n' +
    `<b>Nombre:</b> ${escapar(nombre)}\n` +
    `<b>Correo:</b> ${escapar(correo)}\n\n` +
    escapar(mensaje);

  try {
    const respuesta = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: texto,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!respuesta.ok) {
      // Telegram rechazó el envío (token o chat_id mal puestos, bot sin /start, etc.)
      return res.status(500).json({ ok: false, error: 'No se pudo entregar el mensaje' });
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(500).json({ ok: false, error: 'Error de conexión' });
  }
}
