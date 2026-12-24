# BeniQ — cómo está ordenado el proyecto

```
index.js                      Arranque (≈ 25 líneas): carga los módulos y enciende el servidor
package.json                  (sin cambios)
index.html / admin.html / deposito.html   Estructura de cada pantalla (HTML)
public/
  css/  chofer.css  supervisor.css  deposito.css     Estilos de cada pantalla
  js/   chofer.js   supervisor.js   deposito.js      Lógica de cada pantalla
server/
  core.js        Servidor Express, páginas y conexión de SOLO LECTURA a Gescom
  base.js        Base propia (Supabase): conexión, tablas automáticas, limpieza diaria
  auth.js        Login, tokens, PIN, requireChofer / requireAdmin
  gescom.js      Consultas compartidas a Gescom (deudas, exhibidores, código de cliente)
  xlsx.js        Generador de Excel y utilidades de fechas
  rutas/
    choferes.js            Lista de choferes, PIN, login del chofer
    hoja-de-ruta.js        Hoja de ruta, cuenta corriente, cobro contado / cta. cte.
    gps-y-checklist.js     GPS (odómetro diario) y check-lists
    combustible.js         Cargas de combustible
    orden-de-reparto.js    Orden de reparto: propuestas, aprobación, exportación
    importar-orden.js      Importar el orden desde Gescom (Excel)
    documentacion.js       Documentación de camiones y choferes
    deposito.js            Retorno del camión y usuarios del depósito
    jornadas.js            Jornadas y kilómetros
    venta-por-camion.js    Venta por camión + costo logístico (combustible, km GPS) + Excel
    planificacion.js       Acompañantes (usuarios y PIN), planificación diaria de repartos, vista del acompañante
    indicadores.js         Indicadores del chofer para Pepsico (por ahora solo el diagnóstico de datos)
    clientes.js            Seguimiento de clientes, cobertura de marcas, stock en vivo, combos Pehuamar (lista de 227 clientes en server/datos/combos-clientes.json) y ruteo de vendedores (/clientes). Acceso: CLIENTES_PIN (5940) -> Supervisor (SUPERVISOR_PIN, 1234) o Vendedor (VENDEDORES_CODIGOS)
    ruta-sugerida.js       Ruta sugerida, resumen del reparto, diagnóstico
    comprobantes.js        Comprobantes en PDF
```

Dónde tocar según lo que quieras cambiar:
- Un cálculo o endpoint → el archivo del tema en `server/rutas/`.
- Cómo se ve una pantalla → `public/css/<pantalla>.css`.
- Cómo se comporta una pantalla → `public/js/<pantalla>.js`.
- Una tabla nueva → `server/base.js` (MIGRACION).

Novedades: campanita de notificaciones (server/avisos.js + rutas/notificaciones.js + public/js/campana.js), aviso de retornos compacto, cajas obligatorias, resumen mensual de combustible, cabecera con saludo, rediseño del panel admin, costo logístico por cliente/km/% de la venta en Venta por camión. Acompañantes y Planificación de repartos (acompanante.html, rutas/planificacion.js). Página /clientes (gestion.html en la raíz + rutas/clientes.js). Mapa del supervisor: tramos sin señal punteados, paradas, clientes visitados/pendientes del camión elegido y vista satélite. GPS: precisión máxima de envío 50 m y el odómetro no suma tramos menores al error del GPS.

## Depósito (perfil "Encargado depósito" en /gestion, código ENCARGADO_PIN, por defecto 1234)
Cartelera de indicadores por bodeguista (día, semana y mes), ranking, errores de armado e incentivo mensual. Código en `server/rutas/clientes.js` + `gestion.html`.
- Unidades y pedidos: `venta` por `fecha_preparacion`, tipos VEN/FAC-A/FAC-B, artículos con `item.prov_codigo = 100`.
- Errores: NC (`NCR%`) con `motivo_rechazo_desc` en la lista de motivos; solo artículos del proveedor 100; se asignan al día y preparador del pedido original (`venta_referenciada_id`).
- Minutos: el tiempo de picking NO está en la base de Gescom; se importa el Excel del reporte "Picking Bodeguista/Fecha" (botón en "Minutos de armado", tabla `deposito_gescom`). La corrección manual por día (`deposito_minutos`) pisa al valor de Gescom.
- Incentivo: base 65.832 (DEPOSITO_PREMIO_BASE), escalas de la planilla; ver `DEP_INCENTIVO`.
- Variables opcionales: DEPOSITO_PROVEEDOR, DEPOSITO_BODEGUISTAS, DEPOSITO_MOTIVOS (separados por |), ENCARGADO_PIN.
- Ajuste de errores por el encargado: se puede quitar una línea de error (tabla `deposito_error_excluir`) o escribir un total por día y bodeguista (`deposito_errores_ajuste`, reemplaza al calculado).

## CCC Pepsico (pestaña del supervisor en /gestion)
Clientes con 3 unidades o más de productos del proveedor 100 en el mes (facturas menos NC, por `fecha_entrega`) y saldo (`importe_total_c_imp`) mayor a $1.
Objetivo y avance por vendedor, y lista de clientes sin CCC por vendedor y zona (ruta). Objetivo por vendedor: de Gescom (`objetivo_detalle`, objetivo '15', grupo Pepsico, medida Cantidad); lo escrito a mano en la web (tabla `ccc_objetivo` en Supabase) tiene prioridad. Variables opcionales: CCC_MIN_UNIDADES, CCC_OBJETIVO_CODIGO.
Lista de faltantes: filtros por vendedor y día de visita (Lu a Vi), agrupada por vendedor y día; botón PDF (generado en el navegador, sin librerías) que en la PC se descarga y en el celular abre "Compartir" (WhatsApp, etc.).

## /gestion (antes /clientes) — rediseño oscuro y perfil Bodeguista
- La web ahora vive en `/gestion` (archivo `gestion.html`); `/clientes` redirige a `/gestion`. Las rutas de API `/api/seguimiento-clientes/...` no cambiaron.
- Diseño oscuro (paleta BeniQ, Inter, iconos tipo Lucide en SVG), menú lateral expandible/contraíble y barra superior (hora, estado de base de datos, usuario).
- Perfil **Bodeguista** (código `BODEGUISTA_PIN`, por defecto 1234, header `x-bod`): solo lectura, salvo "Pedir cartel" (ver abajo). Ve la tabla mensual de indicadores y el detalle de errores de armado (con filtro por bodeguista). No ve incentivo ($), ranking, minutos ni cartelera; no puede quitar errores, editar minutos ni importar. El servidor solo le habilita `GET /api/seguimiento-clientes/deposito` (sin incentivo); todos los POST siguen siendo del encargado.

## Administración — resúmenes de cuenta corriente en PDF (perfil "Administración" en /gestion)
- Código `ADMINISTRACION_PIN` (por defecto 1234, header `x-adm`). Código en `server/rutas/clientes.js` (sección ADMINISTRACIÓN) + vista `#vAdm` en `gestion.html`.
- Se arma con movimientos reales (el reporte de Gescom calcula mal los saldos): facturas / NC / ND de `venta`; cobros de `caja_movimiento` ("Cobro de cliente <código>", confirmados, varios medios = un cobro); ajustes DAJ/CAJ de `asiento_movimiento` (Gescom los guarda desde jul-2026).
- Saldo anclado a las fotos diarias de `cta_cte_cliente` (variable `CTA_FOTOS_DESDE`, por defecto 2026-07-27): lo que no se puede detallar queda como "Saldo anterior". El saldo se controla contra la foto de la fecha final y la pantalla avisa si no coincide.
- Clientes asociados (sucursales/bocas): grupos guardados en la tabla propia `adm_grupos` (Supabase), con sugerencia por mismo CUIT. Gescom no sincroniza su módulo de "clientes asociados".
- API: `/api/administracion/{grupos,buscar,resumen}`.

## Artículos y carteles de rack (bodeguistas / encargado → Administración)
- Pestaña **Artículos** (perfiles Bodeguista y Encargado): buscador por nombre o código de artículos activos de Gescom (`GET /api/seguimiento-clientes/articulos?q=`). El filtro de "activo" se detecta solo mirando las columnas de `item` (activo / habilitado / inactivo / baja).
- "Pedir cartel" (`POST .../articulos/pedir-cartel`): guarda el pedido en la tabla propia `cartel_pedidos` (código y nombre salen de Gescom, no del navegador; un artículo ya pedido y pendiente no se duplica). Es lo único que el bodeguista puede escribir.
- Perfil **Administración**: menú lateral con dos secciones separadas, "Resúmenes de cuenta" y "Carteles de rack". En Carteles hay una tarjeta con los pedidos pendientes/impresos; "Generar carteles" baja un PDF A4 horizontal, 4 carteles por hoja (código grande + nombre, con guías de corte punteadas) y marca los pedidos como impresos. Se pueden descartar pedidos. API: `/api/administracion/carteles`.

## Rechazos (pestaña del supervisor en /gestion)
- Muestra las notas de crédito (NCR) con motivo de rechazo o de cambio, igual que el reporte manual: fecha, vendedor, motivo, código y razón social del cliente, artículo y suma de cantidad (en negativo, unidades base). `GET /api/seguimiento-clientes/rechazos?desde=&hasta=` (`controlSupervisor`), todos los artículos y proveedores.
- El vendedor es el de la venta original (si la NC no tiene referencia, el de la NC). La fecha es la del comprobante de la NC. Se excluyen las anuladas.
- Filtros en pantalla: período, vendedor, búsqueda por cliente/código/artículo y motivos (por defecto los que le pegan al vendedor; los errores de armado — que son del bodeguista — y las devoluciones por canje quedan apagados pero se pueden prender). Descarga a Excel.

## Reposición (Administración, /gestion)
- Pestaña "Reposición" (rol adm): una sola lista SKU, Nombre, Cajas a reponer, Estado (REPONER URGENTE / SUGERIDO). Se oculta lo que no tiene stock en Almacenamiento. Sin slotting ni Externo en pantalla.
- **La lista de artículos sale de Gescom**: se recorren todos los artículos de la tabla `stock` (cualquier depósito) y los vendidos en la ventana; `repo_base` ya no limita la grilla, solo aporta unidades por caja, cajas por pallet y slotting. Un artículo que está en Gescom y no en `repo_base` aparece en el panel naranja "artículos de Gescom que no estaban en la base de reposición" (campo `nuevos` de la respuesta). Ahí se cargan las unidades por caja y se guarda con `POST /api/administracion/reposicion/base` (upsert en `repo_base`); desde ese momento entra a la grilla. Si el artículo ya tiene unidades por caja en "Cajas y unidades" (`articulos_caja`), se calcula directo.
- Stock por depósito = el de la pestaña Stock (Picking / Almacenamiento / Externo, columna `cantidad` en unidades). Venta diaria = unidades FAC / días con venta en la ventana (30 por defecto).
- Reglas: Picking 2 días, Almacenamiento 4 días (editables en pantalla). Bultos a mover Alm→Picking = faltante / unid. por caja, redondeado hacia arriba y limitado al stock de Almacenamiento; pallets cerrados + bultos sueltos. Viaje Externo = pallets para que Almacenamiento (después de reponer) llegue a 4 días, limitado a lo que hay en Externo.
- Estado: Urgente (picking <= 1 día de venta), Reponer (picking < sugerido), OK.
- Datos de bulto/pallet/slotting: tabla propia `repo_base` (se crea y se carga sola desde `server/datos/repo-base.json`, hojas BultoxPalet y Slotting del Excel). Para corregir un pallet: UPDATE repo_base SET cajas_pallet = .. WHERE codigo = '..'.
- Hoja de lo ya repuesto: `GET /api/administracion/reposicion/movimientos?fecha=` lee `stock_movimiento` (motivo "Movimiento de Almacenamiento hacia Picking", solo la pata que suma), convierte unidades a bultos con `repo_base` y la pantalla imprime una hoja A4 como la orden de reposición. `?diagnostico=1` muestra columnas y muestra.

## Frecuencia de visita (/gestion, roles supervisor y vendedor)
- Pestaña "Frecuencia" (calendario) en `gestion.html` (ids `fq*`). Endpoints en `server/rutas/clientes.js`: `/api/vendedor/frecuencia` (GET/POST/DELETE, vendedor) y `/api/seguimiento-clientes/frecuencia` (supervisor, `?vendedor=`), más `/frecuencia/excel`.
- Lee de `cliente_ruta_hist` la columna de frecuencia y la de primera visita (se detectan por nombre). Valores de Gescom: Semanal, Cada2Semanas (Quincenal), Cada4Semanas (Mensual), Eventual.
- Los cambios se guardan en `clientes_frecuencia` (vendedor, cliente, zona, frecuencia, fecha, día); Gescom no se modifica.
- El Excel del supervisor trae la hoja `asignacion` (mismas 15 columnas que ruta-preventa, solo clientes cambiados) y una hoja "Resumen de cambios".
- `server/xlsx.js`: ahora soporta celdas booleanas y estilo de fecha (`ESTILO.fecha`).

## Portada y cuentas de usuario (/gestion)
- `gestion.html` abre con una portada (`#inicio`, ids `in*`) con botón "Iniciar sesión"; el login es usuario + contraseña (`#login`). Cambio de contraseña obligatorio en el primer ingreso o después de un reseteo (`#claveModal`).
- Server (`server/rutas/clientes.js`, sección CUENTAS): tabla `gestion_usuarios` (scrypt), token firmado `x-token` (12 h) que un middleware `/api` traduce a los encabezados viejos (x-pin, x-sup, x-vendedor…), así todas las rutas siguen igual.
- Rutas: `POST /api/gestion/login`, `GET /api/gestion/yo`, `POST /api/gestion/clave`, y solo administrador: `GET/POST /api/gestion/usuarios`, `PUT /api/gestion/usuarios/:id`, `POST /api/gestion/usuarios/:id/clave`.
- Roles: administrador (ve todo + pestaña Usuarios), supervisor, administracion, encargado, bodeguista, vendedor (atado a su código de vendedor).
- Variables en Render: `ADMIN_USUARIO` / `ADMIN_CLAVE` (primer administrador, por defecto admin / 1234), `SESION_SECRET` (opcional, recomendado), `SOLO_CUENTAS=1` (apaga los códigos viejos 5940/1234 una vez cargados los usuarios).

## Evolución de bodeguistas, errores y menú por áreas
- Errores de armado: ahora cuentan las NC de TODOS los artículos (antes solo proveedor Pepsico). Las unidades y pedidos armados siguen siendo solo Pepsico. El encargado sigue pudiendo "Quitar" líneas.
- Pestaña "Evolución" (encargado y administrador, grupo Depósito): `GET /api/seguimiento-clientes/deposito/anual?anio=` (resumen mensual por bodeguista con las mismas reglas de minutos/errores que la pantalla Indicadores). Muestra mes contra mes, año contra año, gráfico y tipos de error por mes. Métricas: unidades por hora, % errores, errores, unidades, pedidos, horas, días trabajados, unidades por día y por pedido.
- Menú lateral agrupado en Ventas / Depósito / Administración (`GRUPOS_MENU` en `gestion.html`, grupos plegables).
- Frecuencia (ajuste): sin columna Día; la lista de zonas muestra el día de visita entre paréntesis; la frecuencia se muestra tal cual la tiene Gescom (`frecNorm` reconoce Semanal/Cada2Semanas/Cada4Semanas/Eventual y equivalentes en inglés; lo que no reconoce se muestra y se avisa). El supervisor y Administración ven y bajan el Excel (`controlSupAdm`). El Excel conserva los días de Gescom y avisa si la fecha de primera visita no cae en el día de la zona.

## Descarga de la app Android
- `descargar.html` (ruta `/descargar`): página con botón y pasos de instalación. `/beniq.apk` entrega `public/app/beniq.apk` (404 amable si falta). Enlace "Descargar la app para Android" al pie del ingreso de `index.html` (se oculta dentro del APK).
- Para actualizar la app: reemplazar `public/app/beniq.apk` en GitHub (queda publicado en Render).

## Cartelera semanal: semanas partidas por mes
- `depSemanas(mes)` en `gestion.html`: las semanas (lun-vie) solo incluyen los días del mes elegido. Una semana que cruza de mes se ve partida: noviembre "5º SEM (30/11)" y diciembre "1º SEM (01/12 al 04/12)". Antes los días 01-04/12 no se podían ver en ningún mes.

## Relevamiento de teléfonos (módulo provisorio, grupo Ventas, marcado NEW)
- Tabla propia `clientes_telefono` (cliente_id PK, cliente_codigo, vendedor, telefono, sin_telefono, creado, actualizado). Gescom no se toca.
- Vendedor, pestaña "Teléfonos": lista de sus clientes por zona; el número se guarda solo al salir del casillero (8 a 15 dígitos, `+` opcional); "No tiene" cuenta como resuelto. `GET/POST /api/vendedor/telefonos`.
- Supervisor/administrador, pestaña "Teléfonos": avance por vendedor, nuevos cargados en los últimos 7 días, última carga, pendientes por vendedor y Excel con todos los números. `GET /api/seguimiento-clientes/telefonos/resumen | telefonos?vendedor= | telefonos/excel`.
- Apagar al terminar: variable `TELEFONOS_ACTIVO=0` en Render (las pestañas desaparecen y las rutas responden 410; los datos quedan guardados).

## Orden de reparto: zonas del mismo día unificadas
- En "Por día" el chofer ve **un solo renglón por día**: si hay varias zonas el mismo día (ej. 3 pueblos el viernes) se juntan en un único recorrido ("Viernes · 3 zonas · 78 clientes").
- Una propuesta de varias zonas se guarda con `ruta = '302+304+306'` (zonas unidas con `+`) y, si corresponde, `dia = 'lunes+martes'`. Cada ítem trae su `zona`; el Excel para Gescom usa esa zona por cliente.
- Si las zonas juntas repiten números de orden (cada una tiene su 1, 2, 3...), el servidor arma un solo recorrido (una zona tras otra) y numera de corrido; el número original queda en `antesReal` y es el que sale en la columna "anterior" del Excel.
- Días que un chofer reparte juntos: `UNIR_DIAS_DEFECTO` en `server/rutas/orden-de-reparto.js` (hoy MOSCA MAURO ALEXIS: lunes + martes) o variable de entorno `ORDEN_UNIR_DIAS` con JSON, ej. `{"MOSCA MAURO ALEXIS":[["lunes","martes"]]}`.
- Las propuestas viejas por zona suelta no aparecen en la vista unificada (siguen en el panel del supervisor).

## Administración: Cajas y unidades
- Pestaña "Cajas y unidades" (rol adm / admin) en `gestion.html`, grupo Administración.
- Tabla `articulos_caja(codigo PK, descripcion, unid_caja, actualizado)` en la base propia; se crea sola al primer uso.
- Rutas en `server/rutas/clientes.js` (`/api/administracion/articulos-caja`): GET listar, POST alta/cambio (upsert por código), DELETE `?codigo=`, GET `/buscar?q=` (artículos activos de Gescom, solo lectura) y POST `/importar-reposicion` (trae de `repo_base` los que ya tienen unidades por caja, sin pisar los existentes).
- Calculadora: la lista de cajas se guarda en el navegador (localStorage `beniq_cajas_lista`); las unidades se calculan con el catálogo vigente.


## Reunión semanal (Depósito → encargado y bodeguistas, /gestion)
- Archivo nuevo: `server/rutas/reunion-semanal.js` (se registra en `index.js` justo después de `clientes.js`). Usa las cuentas de /gestion (`req.cuenta`): **encargado y administrador** gestionan; **bodeguista** lee y firma. Pestaña "Reunión semanal" dentro del grupo Depósito (`vReunion` en `gestion.html`); el globito rojo muestra minutas sin firmar (bodeguista) o planes vencidos (encargado).
- Tablas propias (se crean solas): `reunion_semanal` (fecha, título, temas, indicadores revisados, acuerdos, estado borrador/enviada/cerrada), `reunion_asistencia` (un renglón por bodeguista convocado: pendiente / firmado / papel / ausente, con fecha y hora de firma) y `reunion_plan` (indicador, acción, responsable o "Todo el equipo", fecha límite, estado pendiente / en curso / cumplido / no cumplido, fecha en que se cumplió, comentario de seguimiento).
- Circuito: el encargado arma la minuta (borrador) → "Guardar y mandar a firmar" → al bodeguista le aparece en "Mis minutas" y la firma escribiendo su contraseña de BeniQ (queda fecha y hora) → si alguien firmó la hoja impresa, el encargado lo marca "Firmó en papel" o "Ausente" → "Cerrar reunión" (se puede reabrir). "Imprimir hoja" saca la minuta con renglones de firma.
- Planes: se cargan dentro de la reunión o en la pestaña "Planes de acción" (filtros abiertos/cerrados, responsable, mes). Al marcar "Cumplido" se pide el día en que se cumplió. Clasificación automática: cumplido a tiempo, cumplido fuera de plazo, no cumplido, vencido (abierto y pasada la fecha) y en plazo.
- Resumen mensual (solo encargado): planes cuya fecha límite cae en el mes; % de cumplimiento = cumplidos / total, % a tiempo; por responsable y por indicador; asistencia por bodeguista; CSV de cada tabla.
- Rutas (`/api/reunion/...`): `lista`, `detalle/:id`, `pendientes`, `bodeguistas`, `guardar`, `enviar/:id`, `cerrar/:id`, `reabrir/:id`, `firmar/:id`, `asistencia/:id`, `planes`, `plan`, `plan/:id/estado`, `resumen`, DELETE `/:id` (solo borradores) y `plan/:id`.

## Check-list obligatorio y recordatorio (app del chofer)
- "Iniciar jornada" se mantiene (enciende GPS y avisos). Debajo de la caja de jornada hay un aviso que dice si el check-list de hoy ya se envió (verde, con la hora) o si falta (amarillo). Al abrir la app sin check-list del día también sale un recordatorio una vez. Si ya lo envió, no se avisa.
- Al iniciar la jornada sin check-list, la app lleva al chofer al formulario. El botón "Enviar check-list y activar GPS" sigue iniciando la jornada si todavía no estaba iniciada.
- Contra los envíos repetidos: el botón se bloquea mientras envía, la app pregunta si ya lo mandó hoy, y el servidor ignora un check-list del mismo chofer y patente dentro de los 3 minutos del anterior (`/api/checklist`).
- Ruta nueva `GET /api/checklist/hoy` (chofer): `{ hecho, hora, dominio }`.

## Login rediseñado (mobile first)
- Archivos del login: `index.html` (bloque `#vista-login`), `public/css/login.css` (estilos, se carga después de `chofer.css`), `public/js/login-ui.js` (solo interfaz: mostrar/ocultar clave, error en el campo, teclado abierto) y `public/img/login-camion.webp` (camión de fondo, 22 KB).
- No cambió la autenticación: se mantienen los ids (`roles`, `rolChofer/rolSup/rolDep/rolAcomp`, `loginForm`, `formSup`, `formDep`, `selectChoferLogin`, `pinLogin`, `claveSup`, `selectDep`, `pinDep`, `btnLogin/btnSup/btnDep`, `apkLink`, `loginSubRol`), los valores `data-rol` y las rutas (`/api/login`, `/api/admin/login`, `/api/deposito/login`, `/descargar`, `/acompanante.html`). En `chofer.js` solo se agregó una llamada de interfaz (`loginMarcarError`) cuando el ingreso falla.
- Celular: perfiles en cuadrícula 2×2 (54 px), campos de 56 px con candado y ojo, botón de 58 px, safe-area, `100dvh`, y el camión/ruta se ocultan con el teclado abierto. Tablet: tarjeta centrada. Escritorio (≥1000 px): panel decorativo lateral con camión y la misma tarjeta de acceso. Celular acostado: perfiles en una fila, sin camión.
- Mientras se ve el login se oculta la barra superior y la barra inferior; los avisos salen arriba.

## Recorrido GPS más prolijo (cola sin conexión + filtro de saltos)
- `public/js/chofer.js`: cada posición se guarda en el celular (`flota_cola_gps`, máx. 900) con su hora real y se envía en orden; si no hay internet se reintenta cada 20 s y al volver la conexión. Se manda `t` (ms) en `/api/ubicacion`.
- `server/rutas/gps-y-checklist.js`: `POST /api/ubicacion` usa `t` como hora de la medición (hasta 12 h atrás) y descarta saltos de más de 160 km/h (responde 202 `ignorada`; no suma km). Si 3 posiciones seguidas coinciden se aceptan y reanclan.
- `public/js/supervisor.js`: `limpiarPuntos()` saca saltos falsos (>45 m/s) al leer; los tramos sin señal (>3 min, o >90 s y >1,2 km) se dibujan punteados en amarillo con tooltip; se ignora el temblor <15 m; el resumen del camión muestra "N cortes de señal (X min)".

## Errores de armado: filtro por día (gestion.html)
- En la tarjeta "ERRORES DE ARMADO" hay un selector **Día** (solo lista los días con errores, con cantidad de líneas y cuántas se quitaron), flechas ◀ ▶ para saltar al día anterior/siguiente con errores y "Ver todos los días". Respeta el período elegido arriba (día/semana/mes) y el filtro de bodeguista. La selección se mantiene al tocar Quitar/Devolver. El Excel descarga solo lo filtrado. Solo front: no cambió el servidor.

## Stock para vendedores (pestaña "Stock" en /gestion)
- `server/rutas/clientes.js`: nueva ruta `GET /api/vendedor/stock` (`controlVendedor`). Usa el mismo stock que el supervisor pero devuelve solo los depósitos Picking, Almacenamiento y Externo (`DEP_VENDEDOR`); el resto (vencidos, roturas, faltantes…) nunca sale del servidor. La ruta del supervisor no cambió.
- `gestion.html`: la pestaña Stock ahora es `data-roles="sup vend"`. Para el vendedor: filtro **Depósito** (Todos con detalle / Picking / Almacenamiento / Externo); en "Todos" se agregan las columnas Picking, Almacenamiento y Externo (en unidades) para ver de un vistazo dónde hay mercadería; se ocultan los chips de depósitos y el diagnóstico de soporte. Buscador, filtros por rubro/marca, "Solo con stock" y Excel funcionan igual. `actualizar()` refresca el stock del vendedor.

## Indicadores del chofer (retorno de cartón) y barra inferior fija
- `server/rutas/indicadores-chofer.js` (nuevo, `require` en `index.js` después de indicadores.js): `GET /api/chofer/indicadores/carton?desde=&hasta=` (`requireChofer`, cada chofer ve solo lo suyo). Lee de Gescom (solo lectura) el artículo de cartón `1100000130` en los remitos **REMI = cajas que salen** y **REME = cajas que vuelven al liquidar** (confirmado contra el informe de Pepsico), por día; devuelve salen, vuelven, faltan, % de retorno, semáforo y cuántas cajas faltan para la meta. Ajustes por variables de entorno (opcionales): `CARTON_ITEM_CODIGO`, `CARTON_TIPO_SALEN`, `CARTON_TIPO_VUELVEN`, `CARTON_META_VERDE` (90) y `CARTON_META_AMARILLO` (80). Semáforo como el informe de Pepsico: verde ≥ 90 %, amarillo ≥ 80 %, rojo por debajo.
- `index.html` + `public/js/chofer.js`: nueva solapa **Indicadores** (sexta, al final de la barra) con selector de período (este mes, mes anterior, 7 y 30 días, fechas a elección), aro con el %, tarjetas Salieron/Volvieron/Faltan y detalle día por día (`indicadoresAbrir`, `indPeriodo`, `indCargar`, `indHtml`).
- `public/css/chofer.css` (bloque final): la barra de navegación dejó de ser una isla flotante: ahora es una barra fija pegada al fondo, a todo el ancho, con íconos de 19 px, etiqueta de 0,6 rem, indicador superior en la solapa activa y respeto del área segura del celular. El contenido tiene más aire abajo (`body` 76 px) y los avisos (toast) suben solo 68 px.

## Retorno de cartón — panel del administrador y correcciones
- `server/rutas/indicadores-chofer.js`: además del indicador del chofer, ahora tiene las rutas de administrador (`requireAdmin`):
  `GET /api/admin/carton/resumen` (total distribuidora + por chofer + día por día), `GET /api/admin/carton/chofer` (detalle diario con dato del sistema vs. corregido),
  `GET /api/admin/carton/choferes`, `PUT /api/admin/carton/ajuste` (guarda/cambia una corrección) y `DELETE /api/admin/carton/ajuste` (la quita).
- Tabla propia `flota_carton_ajuste` (fecha, chofer, salen, vuelven, motivo, editado_por): se crea sola. Gescom no se modifica nunca.
  Una corrección reemplaza el valor del sistema para ese chofer y día; si un número queda vacío se usa el del sistema. Se aplica también en la app del chofer (Indicadores).
- `admin.html` (solapa "Cartón", sección `#seccion-carton`) y `public/js/supervisor.js` (bloque "RETORNO DE CARTÓN": `iniciarCarton`, `cartonCargar`, `cartonDetalle`, `cartonGuardar`, `cartonQuitar`, `cartonAgregar`, `cartonExcel`).

## Ajustes de stock (gestion.html, rol Administración)
- Solapa "Ajustes de stock" (`#vAjustes`, `cargarAjustes`, `renderAjustes`, `ajDetalle`) y ruta `GET /api/administracion/ajustes-stock` en `server/rutas/clientes.js` (`controlAdministracion`).
- Lee `stock_movimiento` de Gescom (solo lectura), detecta solo las columnas (motivo, cantidad_diferencia, item_codigo, fecha_creacion, depósito, usuario, observación) y filtra por motivo ("Ajuste de stock" por defecto; el selector lista los motivos del período).
- Cruce: cada ajuste busca otro de igual cantidad y signo opuesto (mismo artículo y depósito, hasta N días antes/después). Estados: Compensado / Parcial / Sin compensar (posible error). Si los que quedan sin par suman 0 se marcan "compensados en conjunto".
- `?diagnostico=1` devuelve columnas y 5 filas de muestra para ver la estructura de la tabla.

## Mapa del supervisor: clientes del día más rápidos
- `server/rutas/gps-y-checklist.js`: `/api/admin/mapa-clientes` ahora se arma en segundo plano (a los 20 s de arrancar y cada 4 min), con una sola consulta compartida y filtro de fecha por rango; responde al instante desde la memoria. Acepta `?chofer=`.
- `public/js/supervisor.js`: `cargarClientesMapa()` pide la lista apenas abre el panel y la renueva cada 4 min, así al tocar un camión ya está cargada.

## Mapa de flota a pantalla completa
- `admin.html`: botón "⛶ Agrandar" en la tarjeta del mapa y `#mapaWrap` (con botón "✕ Cerrar"); `public/css/supervisor.css` (bloque "Mapa de flota a pantalla completa"); `public/js/supervisor.js` `alternarMapaGrande()` (pasa el mapa al body, Esc también cierra).