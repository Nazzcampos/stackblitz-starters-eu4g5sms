// ================================================================
//  REUNIÓN SEMANAL (Depósito) — /gestion > Depósito > Reunión semanal
//  El encargado de depósito arma la minuta de la reunión con los bodeguistas, carga los planes de acción (con responsable
//  y fecha límite), les hace seguimiento y se los controla mes a mes. Los bodeguistas reciben la minuta en su usuario
//  y la firman con su contraseña (queda registrada fecha y hora). Si alguien firma en papel, el encargado lo marca a mano.
//
//  Quién puede qué (usa las cuentas de /gestion, ver clientes.js):
//    - encargado / administrador: crea reuniones, envía a firmar, carga y actualiza planes, marca asistencia, ve el resumen mensual.
//    - bodeguista: ve las minutas que le enviaron, las firma, y consulta los planes de acción (solo lectura).
//  Tablas propias (se crean solas): reunion_semanal, reunion_asistencia, reunion_plan.
//  Para QUITAR el módulo: borrar este archivo y su línea require en index.js (opcional: DROP TABLE de las tres tablas).
// ================================================================
const crypto = require('crypto');
const { app } = require('../core.js');
const { db } = require('../base.js');

const leerPinEncargado = () => String(process.env.ENCARGADO_PIN || '1234').trim();
const leerPin = () => String(process.env.CLIENTES_PIN || '5940').trim();
const ESTADOS_PLAN = ['pendiente', 'en_curso', 'cumplido', 'no_cumplido'];

const hoyAR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const fechaOk = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T12:00:00Z'));
const mesOk = s => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const txt = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

function clavesIguales(clave, guardada) {
    const [tipo, sal, h] = String(guardada || '').split('$');
    if (tipo !== 'scrypt' || !sal || !h) return false;
    const x = crypto.scryptSync(String(clave), sal, 32), y = Buffer.from(h, 'hex');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---- Quién hace el pedido ----
// Con cuenta: encargado, administrador o bodeguista. Sin cuenta (códigos viejos): el código de encargado alcanza para gestionar.
function actor(req) {
    const c = req.cuenta;
    if (c) {
        if (c.rol === 'encargado' || c.rol === 'administrador') return { gestiona: true, id: c.id, nombre: c.nombre, rol: c.rol };
        if (c.rol === 'bodeguista') return { gestiona: false, id: c.id, nombre: c.nombre, rol: c.rol };
        return null;
    }
    if (process.env.SOLO_CUENTAS !== '1' && String(req.get('x-pin') || '').trim() === leerPin() && String(req.get('x-enc') || '').trim() === leerPinEncargado())
        return { gestiona: true, id: null, nombre: 'Encargado', rol: 'encargado' };
    return null;
}
function acceso(req, res, next) {
    if (!db) return res.status(503).json({ error: 'La base propia (Supabase) no está configurada.' });
    const a = actor(req);
    if (!a) return res.status(403).json({ error: 'Solo el encargado de depósito y los bodeguistas pueden usar la reunión semanal.' });
    req.actor = a; next();
}
function soloGestion(req, res, next) {
    if (!req.actor.gestiona) return res.status(403).json({ error: 'Solo el encargado de depósito puede hacer esto.' });
    next();
}

let tablasListas = false;
async function asegurarTablas() {
    if (tablasListas) return;
    await db.query(`CREATE TABLE IF NOT EXISTS reunion_semanal (
        id serial PRIMARY KEY, fecha date NOT NULL, titulo text NOT NULL DEFAULT '', temas text NOT NULL DEFAULT '',
        indicadores text NOT NULL DEFAULT '', acuerdos text NOT NULL DEFAULT '',
        estado text NOT NULL DEFAULT 'borrador', creada_por text NOT NULL DEFAULT '',
        creado timestamptz NOT NULL DEFAULT now(), enviada_en timestamptz, cerrada_en timestamptz)`);
    await db.query(`CREATE TABLE IF NOT EXISTS reunion_asistencia (
        reunion_id int NOT NULL REFERENCES reunion_semanal(id) ON DELETE CASCADE, usuario_id int NOT NULL, nombre text NOT NULL,
        estado text NOT NULL DEFAULT 'pendiente', firmado_en timestamptz, nota text NOT NULL DEFAULT '',
        PRIMARY KEY (reunion_id, usuario_id))`);
    await db.query(`CREATE TABLE IF NOT EXISTS reunion_plan (
        id serial PRIMARY KEY, reunion_id int REFERENCES reunion_semanal(id) ON DELETE SET NULL,
        indicador text NOT NULL DEFAULT '', accion text NOT NULL, responsable_id int, responsable text NOT NULL DEFAULT 'Todo el equipo',
        fecha_limite date NOT NULL, estado text NOT NULL DEFAULT 'pendiente', fecha_cumplido date, comentario text NOT NULL DEFAULT '',
        creado_por text NOT NULL DEFAULT '', creado timestamptz NOT NULL DEFAULT now(), actualizado timestamptz NOT NULL DEFAULT now())`);
    await db.query(`CREATE INDEX IF NOT EXISTS reunion_plan_fecha ON reunion_plan (fecha_limite)`);
    tablasListas = true;
}
const SQL_FECHAS = `to_char(p.fecha_limite,'YYYY-MM-DD') AS fecha_limite, to_char(p.fecha_cumplido,'YYYY-MM-DD') AS fecha_cumplido`;
const guard = fn => async (req, res) => {
    try { await asegurarTablas(); await fn(req, res); }
    catch (err) { console.error('❌ [reunion]', err.message); res.status(500).json({ error: err.message }); }
};

// Clasificación de un plan (se calcula en el momento, contra la fecha de hoy)
//  cumplido_a_tiempo | cumplido_tarde | no_cumplido | vencido (abierto y pasada la fecha) | en_plazo (abierto)
function clasificar(p, hoy) {
    if (p.estado === 'cumplido') return p.fecha_cumplido && p.fecha_cumplido > p.fecha_limite ? 'cumplido_tarde' : 'cumplido_a_tiempo';
    if (p.estado === 'no_cumplido') return 'no_cumplido';
    return p.fecha_limite < hoy ? 'vencido' : 'en_plazo';
}

// ---- Bodeguistas activos (para convocar y para asignar responsables) ----
app.get('/api/reunion/bodeguistas', acceso, soloGestion, guard(async (req, res) => {
    const r = await db.query(`SELECT id, nombre FROM gestion_usuarios WHERE rol = 'bodeguista' AND activo = true ORDER BY nombre`);
    res.json(r.rows);
}));

// ---- Reuniones ----
// Encargado: todas (filtra por mes). Bodeguista: solo las que le enviaron, con su estado de firma.
app.get('/api/reunion/lista', acceso, guard(async (req, res) => {
    const mes = mesOk(req.query.mes) ? req.query.mes : null;
    const a = req.actor;
    const params = [], w = [];
    if (mes) { params.push(mes + '-01'); w.push(`r.fecha >= $${params.length}::date AND r.fecha < ($${params.length}::date + interval '1 month')`); }
    if (!a.gestiona) { params.push(a.id); w.push(`r.estado <> 'borrador' AND EXISTS (SELECT 1 FROM reunion_asistencia x WHERE x.reunion_id = r.id AND x.usuario_id = $${params.length})`); }
    const r = await db.query(`
        SELECT r.id, to_char(r.fecha,'YYYY-MM-DD') AS fecha, r.titulo, r.estado, r.creada_por,
               (SELECT COUNT(*)::int FROM reunion_asistencia x WHERE x.reunion_id = r.id) AS convocados,
               (SELECT COUNT(*)::int FROM reunion_asistencia x WHERE x.reunion_id = r.id AND x.estado IN ('firmado','papel')) AS firmaron,
               (SELECT COUNT(*)::int FROM reunion_plan p WHERE p.reunion_id = r.id) AS planes
        FROM reunion_semanal r ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.fecha DESC, r.id DESC LIMIT 200`, params);
    let filas = r.rows;
    if (!a.gestiona) {
        const mi = await db.query(`SELECT reunion_id, estado, to_char(firmado_en AT TIME ZONE 'America/Argentina/Buenos_Aires','DD/MM/YYYY HH24:MI') AS firmado FROM reunion_asistencia WHERE usuario_id = $1`, [a.id]);
        const m = new Map(mi.rows.map(x => [x.reunion_id, x]));
        filas = filas.map(f => ({ ...f, mi_estado: (m.get(f.id) || {}).estado || 'pendiente', mi_firma: (m.get(f.id) || {}).firmado || '' }));
    }
    res.json({ filas });
}));

// Cantidad de minutas que el bodeguista todavía no firmó (para el globito de la pestaña)
app.get('/api/reunion/pendientes', acceso, guard(async (req, res) => {
    const a = req.actor;
    if (a.gestiona) {
        const r = await db.query(`SELECT COUNT(*)::int AS n FROM reunion_plan WHERE estado IN ('pendiente','en_curso') AND fecha_limite < $1::date`, [hoyAR()]);
        return res.json({ n: r.rows[0].n, tipo: 'planes vencidos' });
    }
    const r = await db.query(`SELECT COUNT(*)::int AS n FROM reunion_asistencia x JOIN reunion_semanal r ON r.id = x.reunion_id
        WHERE x.usuario_id = $1 AND x.estado = 'pendiente' AND r.estado = 'enviada'`, [a.id]);
    res.json({ n: r.rows[0].n, tipo: 'minutas sin firmar' });
}));

async function detalle(id, a) {
    const r = (await db.query(`SELECT id, to_char(fecha,'YYYY-MM-DD') AS fecha, titulo, temas, indicadores, acuerdos, estado, creada_por,
        to_char(enviada_en AT TIME ZONE 'America/Argentina/Buenos_Aires','DD/MM/YYYY HH24:MI') AS enviada FROM reunion_semanal WHERE id = $1`, [id])).rows[0];
    if (!r) return null;
    const asis = (await db.query(`SELECT usuario_id, nombre, estado, nota, to_char(firmado_en AT TIME ZONE 'America/Argentina/Buenos_Aires','DD/MM/YYYY HH24:MI') AS firmado
        FROM reunion_asistencia WHERE reunion_id = $1 ORDER BY nombre`, [id])).rows;
    if (!a.gestiona && (r.estado === 'borrador' || !asis.some(x => x.usuario_id === a.id))) return null;
    const mi = asis.find(x => x.usuario_id === a.id) || null;
    const planes = (await db.query(`SELECT p.id, p.indicador, p.accion, p.responsable_id, p.responsable, p.estado, p.comentario, ${SQL_FECHAS}
        FROM reunion_plan p WHERE p.reunion_id = $1 ORDER BY p.id`, [id])).rows;
    const hoy = hoyAR();
    planes.forEach(p => { p.clase = clasificar(p, hoy); });
    return { ...r, asistencia: a.gestiona ? asis : [], mi, planes };
}
app.get('/api/reunion/detalle/:id', acceso, guard(async (req, res) => {
    const d = await detalle(parseInt(req.params.id, 10) || 0, req.actor);
    if (!d) return res.status(404).json({ error: 'No se encontró la reunión' });
    res.json(d);
}));

// Crear o editar (solo mientras no esté cerrada). Convocados: lista de ids de bodeguistas (por defecto, todos los activos).
app.post('/api/reunion/guardar', acceso, soloGestion, guard(async (req, res) => {
    const b = req.body || {};
    const fecha = fechaOk(b.fecha) ? b.fecha : hoyAR();
    const titulo = txt(b.titulo, 120) || 'Reunión semanal de depósito';
    const temas = txt(b.temas, 4000), indicadores = txt(b.indicadores, 4000), acuerdos = txt(b.acuerdos, 4000);
    let id = parseInt(b.id, 10) || 0;
    if (id) {
        const ex = (await db.query(`SELECT estado FROM reunion_semanal WHERE id = $1`, [id])).rows[0];
        if (!ex) return res.status(404).json({ error: 'No se encontró la reunión' });
        if (ex.estado === 'cerrada') return res.status(400).json({ error: 'La reunión ya está cerrada y no se puede editar.' });
        await db.query(`UPDATE reunion_semanal SET fecha=$2, titulo=$3, temas=$4, indicadores=$5, acuerdos=$6 WHERE id=$1`, [id, fecha, titulo, temas, indicadores, acuerdos]);
    } else {
        id = (await db.query(`INSERT INTO reunion_semanal (fecha, titulo, temas, indicadores, acuerdos, creada_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [fecha, titulo, temas, indicadores, acuerdos, req.actor.nombre])).rows[0].id;
    }
    // Convocados
    const todos = (await db.query(`SELECT id, nombre FROM gestion_usuarios WHERE rol = 'bodeguista' AND activo = true`)).rows;
    const pedidos = Array.isArray(b.convocados) ? b.convocados.map(Number) : todos.map(x => x.id);
    const elegidos = todos.filter(x => pedidos.includes(x.id));
    for (const u of elegidos) {
        await db.query(`INSERT INTO reunion_asistencia (reunion_id, usuario_id, nombre) VALUES ($1,$2,$3) ON CONFLICT (reunion_id, usuario_id) DO UPDATE SET nombre = EXCLUDED.nombre`, [id, u.id, u.nombre]);
    }
    // Se saca a los que ya no están convocados, salvo los que ya firmaron
    await db.query(`DELETE FROM reunion_asistencia WHERE reunion_id = $1 AND estado = 'pendiente' AND NOT (usuario_id = ANY($2::int[]))`, [id, elegidos.map(x => x.id)]);
    res.json({ ok: true, id });
}));

// "Mandar la minuta": desde acá les aparece a los bodeguistas para firmar
app.post('/api/reunion/enviar/:id', acceso, soloGestion, guard(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const n = (await db.query(`SELECT COUNT(*)::int AS n FROM reunion_asistencia WHERE reunion_id = $1`, [id])).rows[0].n;
    if (!n) return res.status(400).json({ error: 'No hay bodeguistas convocados. Revisá que existan usuarios con rol bodeguista.' });
    const r = await db.query(`UPDATE reunion_semanal SET estado = 'enviada', enviada_en = COALESCE(enviada_en, now()) WHERE id = $1 AND estado IN ('borrador','enviada') RETURNING id`, [id]);
    if (!r.rows.length) return res.status(400).json({ error: 'No se pudo enviar: la reunión no existe o ya está cerrada.' });
    res.json({ ok: true });
}));
app.post('/api/reunion/cerrar/:id', acceso, soloGestion, guard(async (req, res) => {
    const r = await db.query(`UPDATE reunion_semanal SET estado = 'cerrada', cerrada_en = now() WHERE id = $1 AND estado = 'enviada' RETURNING id`, [parseInt(req.params.id, 10) || 0]);
    if (!r.rows.length) return res.status(400).json({ error: 'Solo se puede cerrar una reunión que ya fue enviada.' });
    res.json({ ok: true });
}));
app.post('/api/reunion/reabrir/:id', acceso, soloGestion, guard(async (req, res) => {
    await db.query(`UPDATE reunion_semanal SET estado = 'enviada', cerrada_en = NULL WHERE id = $1 AND estado = 'cerrada'`, [parseInt(req.params.id, 10) || 0]);
    res.json({ ok: true });
}));
app.delete('/api/reunion/:id', acceso, soloGestion, guard(async (req, res) => {
    const r = await db.query(`DELETE FROM reunion_semanal WHERE id = $1 AND estado = 'borrador' RETURNING id`, [parseInt(req.params.id, 10) || 0]);
    if (!r.rows.length) return res.status(400).json({ error: 'Solo se pueden borrar reuniones que todavía no se enviaron.' });
    res.json({ ok: true });
}));

// ---- Firma del bodeguista: confirma su asistencia con su contraseña ----
app.post('/api/reunion/firmar/:id', acceso, guard(async (req, res) => {
    const a = req.actor;
    if (a.gestiona || !a.id) return res.status(403).json({ error: 'La firma es personal de cada bodeguista.' });
    const id = parseInt(req.params.id, 10) || 0;
    const clave = String((req.body || {}).clave || '');
    if (!clavesIguales(clave, req.cuenta.clave_hash)) return res.status(400).json({ error: 'Tu contraseña no es correcta. Para firmar tenés que escribir la contraseña con la que entrás a BeniQ.' });
    const r = await db.query(`UPDATE reunion_asistencia x SET estado = 'firmado', firmado_en = now(), nota = $3
        FROM reunion_semanal s WHERE x.reunion_id = s.id AND x.reunion_id = $1 AND x.usuario_id = $2 AND s.estado = 'enviada' AND x.estado IN ('pendiente','ausente')
        RETURNING x.reunion_id`, [id, a.id, txt((req.body || {}).nota, 300)]);
    if (!r.rows.length) return res.status(400).json({ error: 'No hay nada para firmar: la minuta ya está firmada, cerrada, o no te convocaron.' });
    res.json({ ok: true });
}));

// El encargado marca a mano: firmó en papel / ausente (con motivo) / vuelve a pendiente
app.post('/api/reunion/asistencia/:id', acceso, soloGestion, guard(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0, uid = parseInt((req.body || {}).usuario_id, 10) || 0;
    const estado = String((req.body || {}).estado || '');
    if (!['papel', 'ausente', 'pendiente'].includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
    const r = await db.query(`UPDATE reunion_asistencia SET estado = $3, nota = $4, firmado_en = CASE WHEN $3 = 'papel' THEN now() ELSE NULL END
        WHERE reunion_id = $1 AND usuario_id = $2 RETURNING usuario_id`, [id, uid, estado, txt((req.body || {}).nota, 300)]);
    if (!r.rows.length) return res.status(404).json({ error: 'Ese bodeguista no está convocado a la reunión.' });
    res.json({ ok: true });
}));

// ---- Planes de acción ----
// Lista con filtros: estado (abiertos|cerrados|todos), mes de la fecha límite, responsable. El bodeguista ve los suyos y los del equipo.
app.get('/api/reunion/planes', acceso, guard(async (req, res) => {
    const a = req.actor, hoy = hoyAR();
    const params = [], w = [];
    const ver = String(req.query.ver || 'abiertos');
    if (ver === 'abiertos') w.push(`p.estado IN ('pendiente','en_curso')`);
    else if (ver === 'cerrados') w.push(`p.estado IN ('cumplido','no_cumplido')`);
    if (mesOk(req.query.mes)) { params.push(req.query.mes + '-01'); w.push(`p.fecha_limite >= $${params.length}::date AND p.fecha_limite < ($${params.length}::date + interval '1 month')`); }
    if (parseInt(req.query.reunion, 10)) { params.push(parseInt(req.query.reunion, 10)); w.push(`p.reunion_id = $${params.length}`); }
    if (!a.gestiona) { params.push(a.id); w.push(`(p.responsable_id IS NULL OR p.responsable_id = $${params.length})`); }
    else if (parseInt(req.query.responsable, 10)) { params.push(parseInt(req.query.responsable, 10)); w.push(`p.responsable_id = $${params.length}`); }
    const r = await db.query(`SELECT p.id, p.reunion_id, p.indicador, p.accion, p.responsable_id, p.responsable, p.estado, p.comentario, ${SQL_FECHAS},
            (SELECT to_char(r.fecha,'YYYY-MM-DD') FROM reunion_semanal r WHERE r.id = p.reunion_id) AS reunion_fecha
        FROM reunion_plan p ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY p.fecha_limite, p.id LIMIT 500`, params);
    r.rows.forEach(p => { p.clase = clasificar(p, hoy); });
    res.json({ hoy, filas: r.rows });
}));

async function responsableDe(rid) {
    const id = parseInt(rid, 10) || 0;
    if (!id) return { id: null, nombre: 'Todo el equipo' };
    const u = (await db.query(`SELECT id, nombre FROM gestion_usuarios WHERE id = $1 AND rol = 'bodeguista'`, [id])).rows[0];
    return u ? { id: u.id, nombre: u.nombre } : { id: null, nombre: 'Todo el equipo' };
}
app.post('/api/reunion/plan', acceso, soloGestion, guard(async (req, res) => {
    const b = req.body || {};
    const accion = txt(b.accion, 600);
    if (!accion) return res.status(400).json({ error: 'Escribí la acción a realizar.' });
    if (!fechaOk(b.fecha_limite)) return res.status(400).json({ error: 'Elegí la fecha límite del plan.' });
    const resp = await responsableDe(b.responsable_id);
    const reunion = parseInt(b.reunion_id, 10) || null;
    const id = parseInt(b.id, 10) || 0;
    if (id) {
        const r = await db.query(`UPDATE reunion_plan SET indicador=$2, accion=$3, responsable_id=$4, responsable=$5, fecha_limite=$6, actualizado=now() WHERE id=$1 RETURNING id`,
            [id, txt(b.indicador, 80), accion, resp.id, resp.nombre, b.fecha_limite]);
        if (!r.rows.length) return res.status(404).json({ error: 'No se encontró el plan' });
        return res.json({ ok: true, id });
    }
    const r = await db.query(`INSERT INTO reunion_plan (reunion_id, indicador, accion, responsable_id, responsable, fecha_limite, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [reunion, txt(b.indicador, 80), accion, resp.id, resp.nombre, b.fecha_limite, req.actor.nombre]);
    res.json({ ok: true, id: r.rows[0].id });
}));
// Seguimiento: cambiar estado (con fecha en que se cumplió) y dejar comentario
app.post('/api/reunion/plan/:id/estado', acceso, soloGestion, guard(async (req, res) => {
    const b = req.body || {};
    const estado = String(b.estado || '');
    if (!ESTADOS_PLAN.includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
    const cerrado = estado === 'cumplido' || estado === 'no_cumplido';
    const cuando = cerrado ? (fechaOk(b.fecha_cumplido) ? b.fecha_cumplido : hoyAR()) : null;
    const r = await db.query(`UPDATE reunion_plan SET estado=$2, fecha_cumplido=$3, comentario = CASE WHEN $4::text IS NULL THEN comentario ELSE $4 END, actualizado=now() WHERE id=$1 RETURNING id`,
        [parseInt(req.params.id, 10) || 0, estado, estado === 'cumplido' ? cuando : null, b.comentario == null ? null : txt(b.comentario, 600)]);
    if (!r.rows.length) return res.status(404).json({ error: 'No se encontró el plan' });
    res.json({ ok: true });
}));
app.delete('/api/reunion/plan/:id', acceso, soloGestion, guard(async (req, res) => {
    await db.query(`DELETE FROM reunion_plan WHERE id = $1`, [parseInt(req.params.id, 10) || 0]);
    res.json({ ok: true });
}));

// ---- Resumen mensual: cumplimiento de planes y asistencia ----
//  Planes del mes = los que vencen (fecha límite) dentro del mes. % cumplimiento = cumplidos (a tiempo o tarde) / total.
app.get('/api/reunion/resumen', acceso, soloGestion, guard(async (req, res) => {
    const mes = mesOk(req.query.mes) ? req.query.mes : hoyAR().slice(0, 7);
    const hoy = hoyAR();
    const pl = (await db.query(`SELECT p.id, p.indicador, p.accion, p.responsable_id, p.responsable, p.estado, p.comentario, ${SQL_FECHAS}
        FROM reunion_plan p WHERE p.fecha_limite >= $1::date AND p.fecha_limite < ($1::date + interval '1 month') ORDER BY p.fecha_limite, p.id`, [mes + '-01'])).rows;
    pl.forEach(p => { p.clase = clasificar(p, hoy); });
    const cuenta = lista => {
        const c = { total: lista.length, cumplido_a_tiempo: 0, cumplido_tarde: 0, no_cumplido: 0, vencido: 0, en_plazo: 0 };
        lista.forEach(p => c[p.clase]++);
        c.cumplidos = c.cumplido_a_tiempo + c.cumplido_tarde;
        c.pct_cumplimiento = c.total ? Math.round(c.cumplidos / c.total * 1000) / 10 : null;
        c.pct_a_tiempo = c.total ? Math.round(c.cumplido_a_tiempo / c.total * 1000) / 10 : null;
        return c;
    };
    const agrupar = campo => {
        const m = new Map();
        pl.forEach(p => { const k = p[campo] || (campo === 'indicador' ? 'Sin indicador' : 'Todo el equipo'); if (!m.has(k)) m.set(k, []); m.get(k).push(p); });
        return [...m.entries()].map(([nombre, l]) => ({ nombre, ...cuenta(l) })).sort((x, y) => y.total - x.total || x.nombre.localeCompare(y.nombre));
    };
    // Reuniones y asistencia del mes
    const reu = (await db.query(`SELECT id, to_char(fecha,'YYYY-MM-DD') AS fecha, titulo, estado FROM reunion_semanal
        WHERE estado <> 'borrador' AND fecha >= $1::date AND fecha < ($1::date + interval '1 month') ORDER BY fecha`, [mes + '-01'])).rows;
    const asis = reu.length ? (await db.query(`SELECT usuario_id, nombre, estado FROM reunion_asistencia WHERE reunion_id = ANY($1::int[])`, [reu.map(r => r.id)])).rows : [];
    const porPersona = new Map();
    asis.forEach(x => {
        if (!porPersona.has(x.usuario_id)) porPersona.set(x.usuario_id, { nombre: x.nombre, convocado: 0, firmo: 0, ausente: 0, pendiente: 0 });
        const p = porPersona.get(x.usuario_id); p.convocado++;
        if (x.estado === 'firmado' || x.estado === 'papel') p.firmo++; else if (x.estado === 'ausente') p.ausente++; else p.pendiente++;
    });
    const asistencia = [...porPersona.values()].map(p => ({ ...p, pct: p.convocado ? Math.round(p.firmo / p.convocado * 1000) / 10 : null })).sort((x, y) => x.nombre.localeCompare(y.nombre));
    res.json({ mes, hoy, reuniones: reu, general: cuenta(pl), por_responsable: agrupar('responsable'), por_indicador: agrupar('indicador'), planes: pl, asistencia });
}));

console.log('📋 Módulo Reunión semanal (planes de acción y minutas con firma) activo');
