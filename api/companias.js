// Lista de comandancias (CD), compañías y unidades, tomada de la página
// pública del SGO: https://www.bomberosperu.gob.pe/sgo/ceem/SGO_CEEM_CDVehiculos.asp
// Esa página solo muestra una CD a la vez (la opción "Todos" sale vacía),
// así que se piden todas en paralelo y se juntan.
//
// La lista casi no cambia, así que se guarda 6 horas en memoria y en la CDN.

const URL_SGO = "https://www.bomberosperu.gob.pe/sgo/ceem/SGO_CEEM_CDVehiculos.asp";
const CACHE_MS = 6 * 60 * 60 * 1000;

let cache = { at: 0, data: null, pending: null };

async function pedirPagina(cboCD) {
  const res = await fetch(URL_SGO, {
    method: cboCD ? "POST" : "GET",
    body: cboCD ? `cboCD=${encodeURIComponent(cboCD)}` : undefined,
    headers: cboCD ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`SGO respondió ${res.status}`);
  // La página está en latin1 (tildes en nombres como "Huánuco").
  return new TextDecoder("latin1").decode(await res.arrayBuffer());
}

// "XXV Comandancia Departamental Lima Norte" -> "Lima Norte"
function nombreCorto(nombre) {
  return nombre
    .replace(/^[IVXLC]+\s+/, "")
    .replace(/^Comandancia Departamental\s*-?\s*/i, "")
    .trim();
}

async function leerComandancias() {
  const inicio = await pedirPagina();
  const ini = inicio.indexOf('name="cboCD"');
  const select = inicio.slice(ini, inicio.indexOf("</select>", ini));
  const cds = [...select.matchAll(/<option value="(\d+)"[^>]*>\s*([^<]+?)\s*<\/option>/g)].map((m) => {
    const nombre = m[2].replace(/\s+/g, " ").trim();
    return { codigo: m[1], nombre, corto: nombreCorto(nombre) };
  });
  if (!cds.length) throw new Error("No se encontró la lista de comandancias");

  await Promise.all(
    cds.map(async (cd) => {
      const html = await pedirPagina(cd.codigo);
      // Cada compañía es una fila que empieza con el enlace CiaVehiculo(...)
      cd.companias = html
        .split(/javascript:CiaVehiculo\(/)
        .slice(1)
        .map((fila) => {
          const cia = (/>\s*(B-\d+)\s*<\/td>/.exec(fila) || [])[1];
          const unidades = [...fila.matchAll(/bgcolor=#[0-9A-F]{6}\s*>\s*([^<]+?)\s*<\/td>/gi)].map((m) => m[1].trim());
          return { cia, unidades };
        })
        .filter((c) => c.cia);
    })
  );

  return cds.filter((cd) => cd.companias.length);
}

function obtenerComandancias() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return Promise.resolve(cache.data);
  if (cache.pending) return cache.pending;
  cache.pending = leerComandancias()
    .then((data) => {
      cache = { at: Date.now(), data, pending: null };
      return data;
    })
    .catch((err) => {
      cache.pending = null;
      throw err;
    });
  return cache.pending;
}

export default async function handler(req, res) {
  try {
    const comandancias = await obtenerComandancias();
    res.setHeader("Cache-Control", "s-maxage=21600, stale-while-revalidate=86400");
    res.status(200).json({ success: true, comandancias });
  } catch (error) {
    console.error("Error al leer compañías del SGO:", error.message);
    res.status(502).json({ success: false, message: "No se pudo obtener la lista de compañías." });
  }
}
