// Indicadores del chofer (los que mide Pepsico y la distribuidora). Por ahora: RETORNO DE CARTÓN.
// En Gescom el cartón se anota con un artículo ("Caja de Cartón Recuperada Buen Estado") en dos remitos a nombre del chofer:
//   REMI = cajas que SALEN con el camión   ·   REME = cajas que VUELVEN al liquidar
//   (confirmado con el informe de Pepsico: Avaca Héctor, mes anterior: 724 cajas salieron, 714 volvieron = 98,6 %)
// Retorno % = cajas que volvieron / cajas que salieron. Todo es de solo lectura (Gescom).
const { app, pool } = require('../core.js');
const { requireChofer } = require('../auth.js');
const { hoyArgentina, fechaValida } = require('./documentacion.js');
const { filtroAnuladas } = require('./deposito.js');

const ITEM_CARTON = process.env.CARTON_ITEM_CODIGO || '1100000130';
const TIPO_SALEN = process.env.CARTON_TIPO_SALEN || 'REMI';
const TIPO_VUELVEN = process.env.CARTON_TIPO_VUELVEN || 'REME';
// Semáforo como el informe de Pepsico: verde desde la meta, amarillo desde el mínimo, rojo por debajo
const META_VERDE = Number(process.env.CARTON_META_VERDE) || 90;
const META_AMARILLO = Number(process.env.CARTON_META_AMARILLO) || 80;

const semaforo = p => (p === null ? 'sin' : p >= META_VERDE ? 'verde' : p >= META_AMARILLO ? 'amarillo' : 'rojo');
const redondear1 = n => Math.round(n * 10) / 10;

// GET /api/chofer/indicadores/carton?desde=YYYY-MM-DD&hasta=YYYY-MM-DD   (el chofer ve solo lo suyo)
app.get('/api/chofer/indicadores/carton', requireChofer, async (req, res) => {
    const hoy = hoyArgentina();
    let hasta = fechaValida(req.query.hasta) ? req.query.hasta : hoy;
    let desde = fechaValida(req.query.desde) ? req.query.desde : hoy.slice(0, 7) + '-01';
    if (desde > hasta) [desde, hasta] = [hasta, desde];
    if (Date.parse(hasta) - Date.parse(desde) > 400 * 86400000) return res.status(400).json({ error: 'El período no puede superar 13 meses' });
    try {
        const filtro = await filtroAnuladas();
        const r = await pool.query(`/*CARTONCHOFER*/ SELECT to_char(v.fecha_entrega::date, 'YYYY-MM-DD') AS dia,
                COALESCE(SUM(vi.cantidad) FILTER (WHERE v.tipo_comprobante_codigo = $4), 0)::float8 AS salen,
                COALESCE(SUM(vi.cantidad) FILTER (WHERE v.tipo_comprobante_codigo = $5), 0)::float8 AS vuelven
            FROM venta v JOIN venta_item vi ON vi.venta_id = v.id AND vi.tenant_id = v.tenant_id
            WHERE trim(v.empleado_chofer_nombre) = trim($1) AND v.fecha_entrega::date BETWEEN $2::date AND $3::date
              AND vi.item_codigo = '${ITEM_CARTON.replace(/'/g, '')}' AND v.tipo_comprobante_codigo IN ($4, $5)${filtro}
            GROUP BY 1 ORDER BY 1`, [req.chofer, desde, hasta, TIPO_SALEN, TIPO_VUELVEN]);
        const dias = r.rows.map(f => {
            const salen = Math.round(f.salen), vuelven = Math.round(f.vuelven);
            return { fecha: f.dia, salen, vuelven, pct: salen > 0 ? redondear1(vuelven * 100 / salen) : null };
        });
        const salen = dias.reduce((s, d) => s + d.salen, 0), vuelven = dias.reduce((s, d) => s + d.vuelven, 0);
        const pct = salen > 0 ? redondear1(vuelven * 100 / salen) : null;
        res.json({
            desde, hasta, salen, vuelven, faltan: Math.max(0, salen - vuelven), pct, estado: semaforo(pct),
            metas: { verde: META_VERDE, amarillo: META_AMARILLO },
            // cuántas cajas más tendrían que volver para llegar a la meta (solo si todavía no la alcanzó)
            paraMeta: salen > 0 && pct !== null && pct < META_VERDE ? Math.max(0, Math.ceil(salen * META_VERDE / 100 - vuelven)) : 0,
            dias
        });
    } catch (err) {
        console.error('❌ [indicadores-chofer] Error en retorno de cartón:', err.message);
        res.status(500).json({ error: 'No se pudo calcular el indicador' });
    }
});

module.exports = {};