// GPS (odómetro diario) y check-lists de los vehículos.
const { app, pool } = require('../core.js');
const { db, requireDb, INICIO_DIA_AR } = require('../base.js');
const { requireChofer, requireAdmin } = require('../auth.js');
const { notificar } = require('../avisos.js');
const { calcularDistancia } = require('../gescom.js');

// --- GPS: cada punto se guarda en Supabase; el odómetro se reinicia cada día (hora de Argentina) ---
// Filtro de saltos: un "pico" de GPS (posición falsa a muchos km) no se guarda ni suma km. Si 3 posiciones seguidas
// coinciden entre sí, se toman como reales (el camión realmente estaba ahí) y se reanclan.
const VEL_MAX_KMH = 160;
const rechazosGps = new Map(); // vehículo -> { n, lat, lon }
app.post('/api/ubicacion', requireChofer, requireDb, async (req, res) => {
    const chofer = req.chofer; // siempre el chofer de la sesión, no el que diga el cuerpo del mensaje
    const latitud = Number((req.body || {}).latitud);
    const longitud = Number((req.body || {}).longitud);
    if (!Number.isFinite(latitud) || !Number.isFinite(longitud) || Math.abs(latitud) > 90 || Math.abs(longitud) > 180) {
        return res.status(400).json({ error: "Faltan datos obligatorios" });
    }
    const vehiculo = String((req.body || {}).vehiculo || 'Sin asignar').trim().slice(0, 30) || 'Sin asignar';
    // Hora real de la medición: la app guarda las posiciones sin señal y las manda al recuperar internet
    let tMed = Number((req.body || {}).t);
    const ahoraMs = Date.now();
    if (!Number.isFinite(tMed) || tMed > ahoraMs + 60000 || tMed < ahoraMs - 12 * 3600 * 1000) tMed = ahoraMs;
    const creadoIso = new Date(tMed).toISOString();
    try {
        const previo = await db.query(
            `SELECT latitud, longitud, creado, distancia_total_km::float8 AS km
             FROM flota_posicion
             WHERE vehiculo = $1 AND creado >= ${INICIO_DIA_AR}
             ORDER BY id DESC LIMIT 1`, [vehiculo]);
        let km = 0;
        if (previo.rows[0]) {
            km = previo.rows[0].km;
            const tramo = calcularDistancia(previo.rows[0].latitud, previo.rows[0].longitud, latitud, longitud);
            const dtH = Math.max((tMed - new Date(previo.rows[0].creado).getTime()) / 3600000, 1 / 3600);
            if (tramo > 0.3 && tramo / dtH > VEL_MAX_KMH) {
                const rj = rechazosGps.get(vehiculo);
                const cerca = rj && calcularDistancia(rj.lat, rj.lon, latitud, longitud) < 0.5;
                if (!(cerca && rj.n >= 2)) {
                    rechazosGps.set(vehiculo, { n: cerca ? rj.n + 1 : 1, lat: latitud, lon: longitud });
                    return res.status(202).json({ exito: true, ignorada: true, distanciaTotalKm: Number(km.toFixed(2)) });
                }
                rechazosGps.delete(vehiculo);
                km = Number(km.toFixed(3));
                await db.query(
                    `INSERT INTO flota_posicion (chofer, vehiculo, latitud, longitud, distancia_total_km, creado) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
                    [chofer, vehiculo, latitud, longitud, km, creadoIso]);
                return res.status(201).json({ exito: true, reanclada: true, distanciaTotalKm: Number(km.toFixed(2)) });
            }
            rechazosGps.delete(vehiculo);
            // Con el vehículo quieto el GPS "baila" unos metros: un tramo menor al error informado (o a 20 m) no se suma
            const errorKm = Math.min(Math.max(Number((req.body || {}).precision) || 0, 0), 150) / 1000;
            if (tramo < 10 && tramo >= Math.max(0.02, errorKm)) km += tramo;
        }
        km = Number(km.toFixed(3));
        await db.query(
            `INSERT INTO flota_posicion (chofer, vehiculo, latitud, longitud, distancia_total_km, creado) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
            [chofer, vehiculo, latitud, longitud, km, creadoIso]);
        await db.query(
            `INSERT INTO flota_odometro_dia (fecha, vehiculo, chofer, km)
             VALUES ((now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, $1, $2, $3)
             ON CONFLICT (fecha, vehiculo) DO UPDATE SET
                km = GREATEST(flota_odometro_dia.km, EXCLUDED.km),
                ultima = now(),
                chofer = CASE WHEN position(EXCLUDED.chofer in flota_odometro_dia.chofer) > 0
                              THEN flota_odometro_dia.chofer
                              ELSE flota_odometro_dia.chofer || ', ' || EXCLUDED.chofer END`,
            [vehiculo, chofer, km]);
        res.status(201).json({ exito: true, distanciaTotalKm: Number(km.toFixed(2)) });
    } catch (err) {
        console.error("❌ Error al guardar ubicación:", err.message);
        res.status(500).json({ error: 'No se pudo guardar la ubicación' });
    }
});

// Puntos de hoy (hasta 4000, los más recientes), del más viejo al más nuevo
app.get('/api/ubicaciones', requireAdmin, requireDb, async (req, res) => {
    try {
        const r = await db.query(
            `SELECT vehiculo, chofer AS chofer_id, latitud, longitud,
                    distancia_total_km::float8 AS "distanciaTotalKm", creado AS fecha_hora
             FROM (SELECT * FROM flota_posicion WHERE creado >= ${INICIO_DIA_AR} ORDER BY id DESC LIMIT 4000) t
             ORDER BY id ASC`);
        res.json(r.rows.map(f => ({ ...f, distanciaTotalKm: Number(f.distanciaTotalKm.toFixed(2)) })));
    } catch (err) {
        console.error("❌ Error al leer ubicaciones:", err.message);
        res.status(500).json({ error: 'No se pudieron leer las ubicaciones' });
    }
});

app.get('/api/estadisticas', requireAdmin, requireDb, async (req, res) => {
    try {
        const r = await db.query(
            `SELECT DISTINCT ON (vehiculo) vehiculo, chofer, distancia_total_km::float8 AS km
             FROM flota_posicion WHERE creado >= ${INICIO_DIA_AR}
             ORDER BY vehiculo, id DESC`);
        res.json(r.rows.map(f => ({ vehiculo: f.vehiculo, chofer: f.chofer, distanciaTotalKm: Number(f.km.toFixed(2)) })));
    } catch (err) {
        res.status(500).json({ error: 'No se pudieron leer las estadísticas' });
    }
});

// --- CHECK-LISTS ---
app.post('/api/checklist', requireChofer, requireDb, async (req, res) => {
    const b = req.body || {};
    const dominio = String(b.dominio || '').trim().toUpperCase().slice(0, 20);
    if (!dominio) return res.status(400).json({ error: "Faltan datos obligatorios" });
    const respuestas = (b.respuestas && typeof b.respuestas === 'object' && !Array.isArray(b.respuestas)) ? b.respuestas : {};
    if (JSON.stringify(respuestas).length > 8000) return res.status(400).json({ error: "Respuestas demasiado largas" });
    try {
        // Si el chofer toca "Enviar" dos o tres veces seguidas (o se le cuelga la señal y reintenta), no se guarda repetido:
        // un check-list igual del mismo chofer y patente en los últimos 3 minutos se toma como el mismo envío.
        const rep = await db.query(
            `SELECT id::int AS id FROM flota_checklist WHERE chofer = $1 AND dominio = $2 AND creado > now() - interval '3 minutes' ORDER BY id DESC LIMIT 1`,
            [req.chofer, dominio]);
        if (rep.rows.length) return res.status(200).json({ exito: true, id: rep.rows[0].id, repetido: true });
        const r = await db.query(
            `INSERT INTO flota_checklist (chofer, dominio, tipo_vehiculo, respuestas, observaciones)
             VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id::int AS id`,
            [req.chofer, dominio, String(b.tipo_vehiculo || '').slice(0, 40), JSON.stringify(respuestas), String(b.observaciones || '').slice(0, 2000)]);
        const fallas = Object.entries(respuestas).filter(([, v]) => String(v).toLowerCase() === 'falla').map(([k]) => k);
        if (fallas.length) notificar('admin', { clave: 'chk|' + r.rows[0].id, tipo: 'checklist', nivel: 'alerta', titulo: `Check-list con fallas: ${dominio}`,
            mensaje: `${req.chofer} reportó ${fallas.length} falla${fallas.length === 1 ? '' : 's'}:\n` + fallas.map(f => '• ' + f).join('\n') + (b.observaciones ? `\nObs.: ${String(b.observaciones).slice(0, 200)}` : '') });
        res.status(201).json({ exito: true, id: r.rows[0].id });
    } catch (err) {
        console.error("❌ Error al guardar check-list:", err.message);
        res.status(500).json({ error: 'No se pudo guardar el check-list' });
    }
});

// ¿Este chofer ya envió el check-list hoy? (la app lo usa para recordárselo si falta)
app.get('/api/checklist/hoy', requireChofer, requireDb, async (req, res) => {
    try {
        const r = await db.query(
            `SELECT creado, dominio FROM flota_checklist WHERE chofer = $1 AND creado >= ${INICIO_DIA_AR} ORDER BY id DESC LIMIT 1`, [req.chofer]);
        res.json(r.rows.length ? { hecho: true, hora: r.rows[0].creado, dominio: r.rows[0].dominio } : { hecho: false });
    } catch (err) {
        res.status(500).json({ error: 'No se pudo consultar el check-list' });
    }
});

app.get('/api/checklists', requireAdmin, requireDb, async (req, res) => {
    try {
        const r = await db.query(
            `SELECT id::int AS id, creado AS marca_temporal, chofer, dominio, tipo_vehiculo, respuestas, observaciones
             FROM (SELECT * FROM flota_checklist ORDER BY id DESC LIMIT 1000) t ORDER BY id ASC`);
        res.json(r.rows);
    } catch (err) {
        console.error("❌ Error al leer check-lists:", err.message);
        res.status(500).json({ error: 'No se pudieron leer los check-lists' });
    }
});

app.delete('/api/checklist/:id', requireAdmin, requireDb, async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'id inválido' });
    try {
        await db.query('DELETE FROM flota_checklist WHERE id = $1', [req.params.id]);
        res.json({ exito: true });
    } catch (err) {
        res.status(500).json({ error: 'No se pudo borrar' });
    }
});


module.exports = {  };

// Clientes del día con su ubicación, para verlos en el mapa del supervisor (se guarda 5 minutos)
let cacheMapaClientes = { t: 0, fecha: '', datos: null };
app.get('/api/admin/mapa-clientes', requireAdmin, async (req, res) => {
    try {
        const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
        if (cacheMapaClientes.datos && cacheMapaClientes.fecha === hoy && Date.now() - cacheMapaClientes.t < 5 * 60 * 1000) {
            return res.json(cacheMapaClientes.datos);
        }
        const r = await pool.query(`/*MAPACLIENTES*/
            SELECT DISTINCT v.cliente_id AS id, v.razon_social AS nombre, v.empleado_chofer_nombre AS chofer,
                   rh.latitud::float8 AS lat, rh.longitud::float8 AS lon
            FROM venta v
            JOIN cliente_ruta_hist rh ON rh.cliente_id = v.cliente_id AND rh.actual = true
            WHERE v.fecha_entrega::date = $1::date
              AND v.empleado_chofer_nombre IS NOT NULL
              AND rh.latitud IS NOT NULL AND rh.latitud != 0
              AND rh.longitud IS NOT NULL AND rh.longitud != 0`, [hoy]);
        // El chofer figura como "cliente" del remito de cajas: no es una parada
        const palabras = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).sort().join(' ');
        const datos = r.rows.filter(f => palabras(f.nombre) !== palabras(f.chofer));
        cacheMapaClientes = { t: Date.now(), fecha: hoy, datos };
        res.json(datos);
    } catch (err) {
        console.error('❌ Error al leer clientes del mapa:', err.message);
        res.status(500).json({ error: 'No se pudieron leer los clientes del día' });
    }
});
