// Indicadores del chofer (los que mide Pepsico y la distribuidora). Por ahora: RETORNO DE CARTÓN.
// En Gescom el cartón se anota con un artículo ("Caja de Cartón Recuperada Buen Estado") en dos remitos a nombre del chofer:
//   REMI = cajas que SALEN con el camión   ·   REME = cajas que VUELVEN al liquidar
//   (confirmado con el informe de Pepsico: Avaca Héctor, mes anterior: 724 cajas salieron, 714 volvieron = 98,6 %)
// Retorno % = cajas que volvieron / cajas que salieron. Gescom es de solo lectura: las CORRECCIONES (cuando algo está mal informado)
// se guardan aparte en la tabla propia flota_carton_ajuste y reemplazan el valor de Gescom de ese día y chofer, en todas las pantallas.
const { app, pool } = require('../core.js');
const { db } = require('../base.js');
const { requireChofer, requireAdmin, claveNombre } = require('../auth.js');
const { hoyArgentina, fechaValida } = require('./documentacion.js');
const { filtroAnuladas } = require('./deposito.js');

const ITEM_CARTON = process.env.CARTON_ITEM_CODIGO || '1100000130';
const TIPO_SALEN = process.env.CARTON_TIPO_SALEN || 'REMI';
const TIPO_VUELVEN = process.env.CARTON_TIPO_VUELVEN || 'REME';
// Semáforo como el informe de Pepsico: verde desde la meta, amarillo desde el mínimo, rojo por debajo
const META_VERDE = Number(process.env.CARTON_META_VERDE) || 90;
const META_AMARILLO = Number(process.env.CARTON_META_AMARILLO) || 80;

const semaforo = p => (p === null || p === undefined ? 'sin' : p >= META_VERDE ? 'verde' : p >= META_AMARILLO ? 'amarillo' : 'rojo');
const redondear1 = n => Math.round(n * 10) / 10;
const pctDe = (salen, vuelven) => (salen > 0 ? redondear1(vuelven * 100 / salen) : null);

// ---------- tabla de correcciones ----------
let tablaLista = null;
function asegurarTabla() {
    if (!db) return Promise.resolve(false);
    if (!tablaLista) {
        tablaLista = db.query(`CREATE TABLE IF NOT EXISTS flota_carton_ajuste (
                fecha date NOT NULL, chofer text NOT NULL, chofer_nombre text NOT NULL,
                salen integer, vuelven integer, motivo text, editado_por text,
                creado timestamptz NOT NULL DEFAULT now(), actualizado timestamptz NOT NULL DEFAULT now(),
                PRIMARY KEY (fecha, chofer))`)
            .then(() => true).catch(err => { console.error('⚠️ [carton] No se pudo crear flota_carton_ajuste:', err.message); tablaLista = null; return false; });
    }
    return tablaLista;
}
asegurarTabla();

async function leerAjustes(desde, hasta) {
    if (!(await asegurarTabla())) return [];
    try {
        const r = await db.query(`SELECT to_char(fecha, 'YYYY-MM-DD') AS fecha, chofer, chofer_nombre, salen, vuelven, motivo, editado_por,
                to_char(actualizado AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI') AS cuando
            FROM flota_carton_ajuste WHERE fecha BETWEEN $1::date AND $2::date`, [desde, hasta]);
        return r.rows;
    } catch (err) { console.error('⚠️ [carton] No se pudieron leer las correcciones:', err.message); return []; }
}

// Cajas por día y chofer según Gescom (de un chofer, o de todos si no se indica)
async function leerGescom(desde, hasta, nombreChofer) {
    const filtro = await filtroAnuladas();
    const params = [desde, hasta, TIPO_SALEN, TIPO_VUELVEN];
    let cond = '';
    if (nombreChofer) { params.push(nombreChofer); cond = ` AND trim(v.empleado_chofer_nombre) = trim($5)`; }
    const r = await pool.query(`/*CARTONCHOFER*/ SELECT to_char(v.fecha_entrega::date, 'YYYY-MM-DD') AS dia, trim(v.empleado_chofer_nombre) AS chofer,
            COALESCE(SUM(vi.cantidad) FILTER (WHERE v.tipo_comprobante_codigo = $3), 0)::float8 AS salen,
            COALESCE(SUM(vi.cantidad) FILTER (WHERE v.tipo_comprobante_codigo = $4), 0)::float8 AS vuelven
        FROM venta v JOIN venta_item vi ON vi.venta_id = v.id AND vi.tenant_id = v.tenant_id
        WHERE v.fecha_entrega::date BETWEEN $1::date AND $2::date AND COALESCE(v.empleado_chofer_nombre, '') <> ''
          AND vi.item_codigo = '${ITEM_CARTON.replace(/'/g, '')}' AND v.tipo_comprobante_codigo IN ($3, $4)${filtro}${cond}
        GROUP BY 1, 2 ORDER BY 1, 2`, params);
    return r.rows.map(f => ({ fecha: f.dia, chofer: f.chofer, salen: Math.round(f.salen), vuelven: Math.round(f.vuelven) }));
}

// Junta Gescom con las correcciones: una fila por (fecha, chofer). Un valor corregido reemplaza al de Gescom; si la corrección
// no trae uno de los dos números (queda vacío), se usa el de Gescom. Una corrección puede crear un día que Gescom no tiene.
function combinar(gescom, ajustes, claveChofer) {
    const mapa = new Map();
    gescom.forEach(g => {
        const k = g.fecha + '|' + claveNombre(g.chofer);
        mapa.set(k, { fecha: g.fecha, chofer: g.chofer, clave: claveNombre(g.chofer), gSalen: g.salen, gVuelven: g.vuelven, aSalen: null, aVuelven: null, motivo: null, editado: null });
    });
    ajustes.forEach(a => {
        if (claveChofer && a.chofer !== claveChofer) return;
        const k = a.fecha + '|' + a.chofer;
        let f = mapa.get(k);
        if (!f) { f = { fecha: a.fecha, chofer: a.chofer_nombre, clave: a.chofer, gSalen: 0, gVuelven: 0, aSalen: null, aVuelven: null, motivo: null, editado: null }; mapa.set(k, f); }
        f.aSalen = a.salen; f.aVuelven = a.vuelven; f.motivo = a.motivo; f.editado = a.cuando ? (a.editado_por ? a.editado_por + ' · ' : '') + a.cuando : null;
    });
    return [...mapa.values()].map(f => {
        const salen = f.aSalen !== null ? f.aSalen : f.gSalen, vuelven = f.aVuelven !== null ? f.aVuelven : f.gVuelven;
        return { ...f, salen, vuelven, pct: pctDe(salen, vuelven), corregido: f.aSalen !== null || f.aVuelven !== null };
    }).sort((x, y) => x.fecha < y.fecha ? -1 : x.fecha > y.fecha ? 1 : x.chofer.localeCompare(y.chofer));
}

function periodo(req) {
    const hoy = hoyArgentina();
    let hasta = fechaValida(req.query.hasta) ? req.query.hasta : hoy;
    let desde = fechaValida(req.query.desde) ? req.query.desde : hoy.slice(0, 7) + '-01';
    if (desde > hasta) [desde, hasta] = [hasta, desde];
    return { desde, hasta, largo: Date.parse(hasta) - Date.parse(desde) > 400 * 86400000 };
}
const totales = filas => {
    const salen = filas.reduce((s, f) => s + f.salen, 0), vuelven = filas.reduce((s, f) => s + f.vuelven, 0), pct = pctDe(salen, vuelven);
    return { salen, vuelven, faltan: Math.max(0, salen - vuelven), pct, estado: semaforo(pct) };
};
const metas = () => ({ verde: META_VERDE, amarillo: META_AMARILLO });

// ---------- CHOFER: GET /api/chofer/indicadores/carton?desde=&hasta=  (cada chofer ve solo lo suyo) ----------
app.get('/api/chofer/indicadores/carton', requireChofer, async (req, res) => {
    const { desde, hasta, largo } = periodo(req);
    if (largo) return res.status(400).json({ error: 'El período no puede superar 13 meses' });
    try {
        const [gescom, ajustes] = await Promise.all([leerGescom(desde, hasta, req.chofer), leerAjustes(desde, hasta)]);
        const filas = combinar(gescom, ajustes, claveNombre(req.chofer));
        const t = totales(filas);
        res.json({
            desde, hasta, ...t, metas: metas(),
            // cuántas cajas más tendrían que volver para llegar a la meta (solo si todavía no la alcanzó)
            paraMeta: t.salen > 0 && t.pct !== null && t.pct < META_VERDE ? Math.max(0, Math.ceil(t.salen * META_VERDE / 100 - t.vuelven)) : 0,
            dias: filas.map(f => ({ fecha: f.fecha, salen: f.salen, vuelven: f.vuelven, pct: f.pct, corregido: f.corregido }))
        });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error en retorno de cartón:', err.message);
        res.status(500).json({ error: 'No se pudo calcular el indicador' });
    }
});

// ---------- ADMINISTRADOR: resumen de toda la distribuidora, por chofer y día por día ----------
app.get('/api/admin/carton/resumen', requireAdmin, async (req, res) => {
    const { desde, hasta, largo } = periodo(req);
    if (largo) return res.status(400).json({ error: 'El período no puede superar 13 meses' });
    try {
        const [gescom, ajustes] = await Promise.all([leerGescom(desde, hasta), leerAjustes(desde, hasta)]);
        const filas = combinar(gescom, ajustes, null);
        const porChofer = new Map(), porDia = new Map();
        filas.forEach(f => {
            const c = porChofer.get(f.clave) || { chofer: f.chofer, salen: 0, vuelven: 0, dias: 0, corregidos: 0 };
            c.salen += f.salen; c.vuelven += f.vuelven; c.dias++; if (f.corregido) c.corregidos++; porChofer.set(f.clave, c);
            const d = porDia.get(f.fecha) || { fecha: f.fecha, salen: 0, vuelven: 0, choferes: 0, corregidos: 0 };
            d.salen += f.salen; d.vuelven += f.vuelven; d.choferes++; if (f.corregido) d.corregidos++; porDia.set(f.fecha, d);
        });
        const conPct = x => ({ ...x, faltan: Math.max(0, x.salen - x.vuelven), pct: pctDe(x.salen, x.vuelven), estado: semaforo(pctDe(x.salen, x.vuelven)) });
        res.json({
            desde, hasta, total: totales(filas), metas: metas(),
            choferes: [...porChofer.values()].map(conPct).sort((a, b) => (b.pct === null) - (a.pct === null) || b.pct - a.pct || a.chofer.localeCompare(b.chofer)),
            dias: [...porDia.values()].map(conPct).sort((a, b) => a.fecha < b.fecha ? -1 : 1),
            correcciones: filas.filter(f => f.corregido).length
        });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error en el resumen de cartón:', err.message);
        res.status(500).json({ error: 'No se pudo calcular el resumen' });
    }
});

// Detalle de un chofer día por día, con lo que dice Gescom y lo corregido, para el panel de correcciones
app.get('/api/admin/carton/chofer', requireAdmin, async (req, res) => {
    const { desde, hasta, largo } = periodo(req);
    const nombre = String(req.query.chofer || '').trim();
    if (!nombre) return res.status(400).json({ error: 'Falta elegir el chofer' });
    if (largo) return res.status(400).json({ error: 'El período no puede superar 13 meses' });
    try {
        const [gescom, ajustes] = await Promise.all([leerGescom(desde, hasta, nombre), leerAjustes(desde, hasta)]);
        const filas = combinar(gescom, ajustes, claveNombre(nombre));
        res.json({ desde, hasta, chofer: nombre, editable: !!db, ...totales(filas), metas: metas(), dias: filas.map(f => ({
            fecha: f.fecha, gSalen: f.gSalen, gVuelven: f.gVuelven, aSalen: f.aSalen, aVuelven: f.aVuelven, salen: f.salen, vuelven: f.vuelven,
            pct: f.pct, estado: semaforo(f.pct), corregido: f.corregido, motivo: f.motivo, editado: f.editado })) });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error en el detalle de cartón:', err.message);
        res.status(500).json({ error: 'No se pudo leer el detalle' });
    }
});

// Lista de choferes para el selector (los que tuvieron movimientos o correcciones en el período)
app.get('/api/admin/carton/choferes', requireAdmin, async (req, res) => {
    const { desde, hasta } = periodo(req);
    try {
        const [gescom, ajustes] = await Promise.all([leerGescom(desde, hasta), leerAjustes(desde, hasta)]);
        const nombres = new Map();
        gescom.forEach(g => nombres.set(claveNombre(g.chofer), g.chofer));
        ajustes.forEach(a => { if (!nombres.has(a.chofer)) nombres.set(a.chofer, a.chofer_nombre); });
        res.json({ choferes: [...nombres.values()].sort((a, b) => a.localeCompare(b)) });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error en la lista de choferes:', err.message);
        res.status(500).json({ error: 'No se pudo leer la lista' });
    }
});

const cantidad = v => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isInteger(n) && n >= 0 && n <= 100000 ? n : NaN;
};
// Guarda o cambia la corrección de un día: PUT { fecha, chofer, salen, vuelven, motivo }. Un número vacío = usar el de Gescom.
app.put('/api/admin/carton/ajuste', requireAdmin, async (req, res) => {
    if (!(await asegurarTabla())) return res.status(503).json({ error: 'La base propia no está disponible para guardar correcciones' });
    const b = req.body || {}, fecha = String(b.fecha || ''), nombre = String(b.chofer || '').trim().slice(0, 80);
    if (!fechaValida(fecha) || !nombre) return res.status(400).json({ error: 'Falta la fecha o el chofer' });
    const salen = cantidad(b.salen), vuelven = cantidad(b.vuelven);
    if (Number.isNaN(salen) || Number.isNaN(vuelven)) return res.status(400).json({ error: 'Las cajas tienen que ser números enteros (0 o más)' });
    if (salen === null && vuelven === null) return res.status(400).json({ error: 'Poné al menos un valor. Para volver al dato original usá "Quitar corrección".' });
    const motivo = String(b.motivo || '').trim().slice(0, 200) || null;
    try {
        await db.query(`INSERT INTO flota_carton_ajuste (fecha, chofer, chofer_nombre, salen, vuelven, motivo, editado_por)
            VALUES ($1::date, $2, $3, $4, $5, $6, 'Administrador')
            ON CONFLICT (fecha, chofer) DO UPDATE SET salen = EXCLUDED.salen, vuelven = EXCLUDED.vuelven, motivo = EXCLUDED.motivo,
                chofer_nombre = EXCLUDED.chofer_nombre, editado_por = EXCLUDED.editado_por, actualizado = now()`,
            [fecha, claveNombre(nombre), nombre, salen, vuelven, motivo]);
        res.json({ exito: true });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error al guardar la corrección:', err.message);
        res.status(500).json({ error: 'No se pudo guardar la corrección' });
    }
});

// Quita la corrección de un día: vuelve a valer lo que dice Gescom
app.delete('/api/admin/carton/ajuste', requireAdmin, async (req, res) => {
    if (!(await asegurarTabla())) return res.status(503).json({ error: 'La base propia no está disponible' });
    const fecha = String(req.query.fecha || ''), nombre = String(req.query.chofer || '').trim();
    if (!fechaValida(fecha) || !nombre) return res.status(400).json({ error: 'Falta la fecha o el chofer' });
    try {
        await db.query(`DELETE FROM flota_carton_ajuste WHERE fecha = $1::date AND chofer = $2`, [fecha, claveNombre(nombre)]);
        res.json({ exito: true });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error al quitar la corrección:', err.message);
        res.status(500).json({ error: 'No se pudo quitar la corrección' });
    }
});

module.exports = { combinar };