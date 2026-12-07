# Parabrisas Catamarca — Arquitectura

## Stack

| Capa | Elección | Por qué |
|---|---|---|
| App web (panel + turnero público) | **Node.js + Express 5** (TypeScript) con vistas **EJS** | Un solo servidor Node para el panel, el turnero público y el webhook. Páginas renderizadas en el servidor y formularios HTML clásicos (POST → redirect); un JS chico (`public/js/app.js`) solo suma comodidades. |
| Base de datos | **PostgreSQL** | Relacional (el stock y la agenda son datos muy relacionados), transacciones y locks para evitar sobreventa y turnos duplicados. |
| ORM | **Prisma 7** + `@prisma/adapter-pg` | Esquema declarativo, migraciones versionadas, tipos generados. |
| Validación | **Zod 4** | Las mismas reglas sirven para formularios y servidor. |
| Estilos | **Tailwind CSS 4** con tokens de marca (`src/web/estilos.css`, se compila con `@tailwindcss/cli` a `public/css/app.css`) | La paleta vive en un solo lugar. |
| Tests | **Vitest** | Lógica de agenda como función pura, testeada sin base. |
| Sesión | **jose** (JWT firmado en cookie `httpOnly`) + `scrypt` de `node:crypto` | Login propio sin dependencias nativas. Ver "Acceso y sesión". |

Despliegue sugerido: Vercel o un VPS con Node + PostgreSQL gestionado (Neon, Supabase, Railway). Para un solo local alcanza el plan inicial de cualquiera de ellos.

## Estructura

```
prisma/
  schema.prisma          ← modelo de datos completo
  migrations/            ← historial SQL versionado
  seed.ts                ← catálogos + servicios por defecto
src/
  server.ts              ← arranque (lee .env, escucha en PORT)
  app.ts                 ← la app Express: estáticos, seguridad, sesión, rutas, errores
  rutas/                 ← un router por sección (turnos, stock, servicios, usuarios, administracion, reservar…)
  web/                   ← vistas: render con layout, piezas HTML (componentes.ts), iconos, avisos, CSRF, estilos.css
  lib/db.ts              ← cliente Prisma
  lib/tiempo.ts          ← zona horaria (UTC-3), conversión HH:MM ↔ minutos
  lib/sesion.ts          ← cookie de sesión y middlewares (verificarSesion, requerirRol)
  lib/token.ts           ← JWT de sesión (jose)
  lib/password.ts        ← hash de contraseñas (scrypt)
  modules/
    inventario/          ← schemas.ts (Zod) + cristal.service.ts
    campos/              ← campos configurables: registro del sistema, combinación, valores propios, servicios
    turnos/              ← schemas.ts + servicio.service.ts + disponibilidad.ts (pura, con tests)
    clientes/            ← postventa: reglas.ts, cumpleanos.ts, beneficio.ts, historial.ts (puros, con tests), schemas.ts, cliente.service.ts
    ordenes/             ← órdenes de trabajo: estados.ts y notion.ts (puras, con tests), schemas.ts, orden.service.ts, sincronizar.ts
    vezza/               ← copia de los comprobantes de pago de VEZZA: comprobantes.ts (reglas puras, con tests) y comprobantes.service.ts (sincronización)
views/                   ← plantillas EJS: layouts/ (panel, publico, auth), parciales/ y una carpeta por sección
public/                  ← logo, iconos, js/app.js y css/app.css (generado por Tailwind)
scripts/build.mjs        ← compila el servidor a dist/server.js (esbuild)
```

Cada módulo expone funciones de servicio (`crearCristal`, `registrarMovimiento`, `reservarTurno`...). Las rutas de Express (`src/rutas`) llaman a esas funciones y nunca usan Prisma directamente: así la lógica de negocio queda en un solo lugar.

## Modelo de datos

### Inventario

```
MarcaCristal ─┐
TipoCristal ──┼─< Cristal  (campos propios en la columna extras)
UbicacionVeh ─┘      │
                     ├─< CompatibilidadVehiculo >── ModeloVehiculo >── MarcaVehiculo
                     └─< MovimientoStock
```

| Tabla | Campos clave | Notas |
|---|---|---|
| `marcas_cristal` | nombre | En pantalla es la **Fábrica** del cristal: Pilkington, Sekurit, Original y legítimo, Temcem, Favicur, Polissurex, Glass, Cristem, Fuyao, Otros. |
| `tipos_cristal` | nombre, descripcion | Verde, Verde con degradé. Es un catálogo, no un enum: se amplía desde el panel. |
| `ubicaciones_vehiculo` | nombre, tiene_lado, orden | Parabrisas, luneta, puertas, ventilete… |
| `cristales` | codigo (SKU), codigo_fabricante, descripcion, marca/tipo/ubicacion, lado, ancho_mm, alto_mm, espesor_mm, **cantidad**, stock_minimo, ubicacion_deposito, costo, precio_venta, activo, extras | `cantidad` solo cambia junto con un movimiento. |
| `campos_personalizados` | entidad, clave, etiqueta, ayuda, tipo (TEXTO/TEXTO_LARGO/NUMERO/SI_NO/LISTA/FECHA), requerido, unidad, opciones (JSON), orden, visible, archivado_en | Campos propios definidos desde Administración. Sus valores viven en `cristales.extras`, indexados por `clave` (que no cambia nunca). |
| `configuracion_campos` | entidad, clave, etiqueta, ayuda, oculto, orden | Ajustes del Admin sobre los campos del sistema. Sin fila, rige la configuración de fábrica (`src/modules/campos/registro.ts`). |
| `marcas_vehiculo` / `modelos_vehiculo` | nombre | Toyota → Hilux. |
| `compatibilidades_vehiculo` | cristal_id, modelo_id, anio_desde, anio_hasta, carroceria | Un cristal sirve para N modelos y rangos de años. `anio_hasta` nulo = sigue vigente. |
| `movimientos_stock` | cristal_id, tipo (INGRESO/EGRESO/AJUSTE), cantidad (con signo), saldo, motivo, turno_id | Historial auditable. Un egreso puede vincularse al turno de colocación. |

Los campos fijos cubren lo que se busca y filtra siempre (marca, tipo, ubicación, tamaño, stock). Lo variable según el modelo del vehículo va en `caracteristicas`, así se suman atributos sin tocar el esquema.

### Turnos

```
Servicio ─< HorarioServicio
   │ └───< BloqueoAgenda   (servicio_id nulo = cierra todo el local)
   └─< Turno >── Cliente
         └── Cristal (opcional, para colocaciones)
```

| Tabla | Campos clave | Notas |
|---|---|---|
| `servicios` | nombre, slug, duracion_minutos, intervalo_minutos, margen_minutos, capacidad, anticipacion_minutos, precio_base, color, requiere_cristal, activo, archivado_en | Cada servicio se configura por separado. |
| `horarios_servicio` | servicio_id, dia_semana (0–6), hora_inicio, hora_fin (minutos desde 00:00) | Admite varias franjas por día (horario cortado). |
| `bloqueos_agenda` | servicio_id?, inicio, fin, motivo | Feriados, vacaciones, cierres puntuales. |
| `clientes` | nombre, telefono, email | Se reutiliza por teléfono. |
| `turnos` | servicio_id, cliente_id, inicio, fin, estado, vehiculo, patente, cristal_id, precio | `fin` y `precio` se copian al reservar: si después cambia el servicio, los turnos ya dados no se alteran. |

**Parámetros por servicio:**
- `duracionMinutos`: cuánto dura el trabajo.
- `intervaloMinutos`: cada cuánto se ofrece un horario de inicio (un lavado de 60' ofrecido cada 30').
- `margenMinutos`: preparación o limpieza después de cada trabajo.
- `capacidad`: vehículos atendidos a la vez (boxes u operarios).
- `anticipacionMinutos`: antelación mínima para reservar.

**Cálculo de disponibilidad** (`modules/turnos/disponibilidad.ts`): recorre cada franja del día en pasos de `intervalo`, descarta los inicios cuyo trabajo no termina antes del cierre, los que caen dentro de un bloqueo y los que no respetan la anticipación. Para cada inicio calcula la **máxima simultaneidad real** de los turnos existentes (no la cantidad de turnos superpuestos). Así, con capacidad 2, dos turnos consecutivos que nunca coinciden entre sí ocupan un solo cupo.

**Reservas concurrentes:** `reservarTurno` toma un `pg_advisory_xact_lock` por servicio y recalcula la disponibilidad dentro de la transacción. Si dos personas eligen el último cupo a la vez, una recibe `TurnoNoDisponibleError`.

**Baja de servicios:** si nunca tuvo turnos se borra. Si tiene historial se **archiva** (`activo = false`, `archivado_en`): deja de ofrecerse y los turnos pasados siguen consultables.

### Órdenes de trabajo (seguros y particulares)

Reemplazan la base "Órdenes de Trabajo" de Notion. Diseño completo en `docs/superpowers/specs/2026-10-14-ordenes-trabajo-design.md`.

```
Cliente ─< OrdenTrabajo >── Aseguradora / Proveedor / Cristal (opcionales)
             │  └── Turno (opcional, 1 a 1)
             └─< CobroOrden
```

| Tabla | Campos clave | Notas |
|---|---|---|
| `aseguradoras`, `proveedores` | nombre (único), activo | Listas en Administración → Órdenes de trabajo. |
| `ordenes_trabajo` | numero (correlativo), tipo (`SEGURO`/`PARTICULAR`), estado, recibida_el (DATE), cliente_id, vehiculo, patente (normalizada: `AF722KI`), aseguradora_id, siniestro, codigo_cristal (texto libre), cristal_id, proveedor_id, turno_id (único), importe_total, factura_numero/fecha/importe, observaciones | |
| `cobros_orden` | orden_id, fecha, monto, pagador (`ASEGURADORA`/`CLIENTE`), medio | Cobros parciales: el saldo es `importe_total − Σ cobros − seña abonada`. |

**Seña de un particular.** Las órdenes Particular llevan `sena_monto` y `sena_abonada` (en el formulario, "Seña abonada" con un check, al lado de la fecha de recepción). Cualquiera carga el monto; **solo el Admin** da por abonada la seña (Cobranzas → "Señas por confirmar", o la ficha), y una vez abonada el resto ya no puede cambiar ni el monto ni la casilla. La seña no es un cobro más: cuenta como cobrado únicamente mientras `sena_abonada` es verdadero (`cobradoDe`, `modules/ordenes/estados.ts`), así confirmarla y deshacerla es reversible y no deja filas sueltas. Confirmarla puede dejar la orden Cobrada, y deshacerla la devuelve a Facturada o Instalada. La seña no puede superar el importe total, y una orden con seña abonada no pasa a Seguro. En un Seguro la seña se descarta.

**Estados** (`modules/ordenes/estados.ts`, puro): Falta pedir → Pedido → Turno asignado → Instalada → Facturada → Cobrada, más Cancelada. Todos se eligen a mano menos **Cobrada**, que la pone el sistema cuando lo cobrado alcanza el total y el trabajo está hecho (Instalada o Facturada); si después se borra un cobro o sube el total, vuelve atrás. Cargar el número de factura pasa una Instalada a Facturada. No se registra un cobro sin importe total ni uno que supere el saldo. Las operaciones de plata y estado de una orden se serializan con `pg_advisory_xact_lock` por orden.

**Turno.** "Dar turno" crea un turno real en la agenda (mismo bloqueo por servicio y misma disponibilidad que las reservas) con el cliente, vehículo, patente y cristal de la orden, y la pasa a Turno asignado. `cambiarEstadoTurno` llama a `sincronizarOrdenConTurno` en su transacción: turno completado → Instalada (y se descuenta el stock como siempre); cancelado o ausente → vuelve a Pedido y se puede dar otro turno. Editar la orden actualiza los datos del turno que todavía no se hizo. La agenda muestra "Orden #N" en esos turnos.

**Importar desde Notion** (`modules/ordenes/notion.ts`, puro): lee el CSV de la exportación por nombre de columna. Las relaciones sin título ("Sin título (link)") se identifican por el link: cada aseguradora y proveedor distinto queda como "Aseguradora N" / "Proveedor N" para renombrar. El código del principio de "Observaciones" va a `codigo_cristal`; en particulares, la columna "Siniestro" son notas de pago y van a observaciones. Corre una sola vez, con el módulo vacío, en una transacción. El formulario manda el CSV como texto (límite de 2 MB solo en esa ruta).

### Clientes y postventa

Diseño completo en `docs/superpowers/specs/2026-10-18-clientes-design.md`. `clientes` suma `fecha_nacimiento`; las tablas nuevas son `beneficios_cliente` (título, tipo porcentaje/monto/otro, valor, vigencia y estado vigente/usado/anulado; "vencido" se calcula) y `saludos_cumple` (un saludo por cliente y año).

- **Lista** `/clientes`: alfabética A→Z sin distinguir mayúsculas ni tildes, agrupada por inicial; los "Sin nombre" de la importación van al final. La búsqueda por nombre se hace en la aplicación porque la base distingue tildes; teléfono, mail y patente se buscan en la base.
- **Ficha** `/clientes/[id]`: datos, beneficios e **historial** que mezcla turnos y órdenes (un turno dado desde una orden se cuenta dentro de la orden, no aparte). El Admin ve además total y saldo de cada orden.
- **Beneficios:** solo el Admin los da, marca como usados o anula (guardia en `/clientes/:id/beneficios`). No se aplican solos a las órdenes.
- **Cumpleaños:** la tarjeta del Panel muestra los de hoy y los próximos 7 días (cruza el fin de año; el 29/02 se festeja el 28/02 en años no bisiestos). "Saludar por WhatsApp" (`POST /clientes/:id/cumple`) asienta el saludo del año con la oferta elegida y redirige a `wa.me` con el mensaje armado (`mensajeCumple`); el formulario abre otra pestaña para que el Panel quede abierto.
- **Eliminar** (`GET/POST /clientes/:id/eliminar`, solo Admin): borra al cliente **con todo su historial** (turnos y sus señas, órdenes y sus cobros, beneficios y saludos), sin vuelta atrás. La pantalla de confirmación (`resumenParaEliminar`) muestra qué se pierde y la plata por cobrar, y exige escribir ELIMINAR. Se borra en orden dentro de una transacción (`eliminarCliente`): las señas y los turnos primero, porque la base los protege. Los movimientos de stock quedan sin turno (el stock no cambia) y la orden de otro cliente que tenía turno con él vuelve a Pedido. La lista tiene los atajos Editar (todos) y Eliminar (Admin).
- No hay unión de clientes duplicados; el teléfono repetido se avisa al crear o editar.

### Zona horaria
Las fechas se guardan en UTC. Las franjas se guardan como minutos locales. Catamarca es UTC-3 fijo (Argentina no usa horario de verano). Toda la conversión está en `src/lib/tiempo.ts`.

## Administración de campos

Solo Admin. `/administracion` muestra una card por módulo (hoy están habilitados **Stock**, **Servicios** y **Órdenes de trabajo**; Turnos y clientes viene después).

Las pantallas de campos están **parametrizadas por módulo**: `MODULOS` (`src/modules/campos/modulos.ts`) fija la entidad y las rutas de cada uno, y las rutas compartidas viven en `src/rutas/administracion.ts` (`/administracion/:modulo/...`). El módulo llega en la URL y se valida con `esModulo`: nunca se confía en él.

**Servicios.** Solo campos propios: valores en `servicios.extras`, se completan en la sección "Datos adicionales" al crear o editar un servicio y se ven en la lista de `/servicios`. Los campos del sistema del servicio (nombre, duración, precio, franjas…) se muestran como **fijos**: no se renombran, ocultan ni mueven, y el servidor lo rechaza aunque el pedido se arme a mano (`CampoSistema.fijo`). No se muestran al cliente en `/reservar`. Un campo propio obligatorio no invalida a los servicios existentes: el valor se pide la próxima vez que se edite el servicio.

- **Campos del sistema** (`src/modules/campos/registro.ts`): los trae el código. Los **protegidos** (código, descripción, marca, tipo, ubicación, stock mínimo, cantidad) no se ocultan ni cambian de tipo; a todos se les puede cambiar etiqueta, ayuda y orden, y a los demás ocultarlos. Esos ajustes se guardan en `configuracion_campos`.
- **Campos propios**: seis tipos (texto, texto largo, número, sí/no, lista, fecha). Definición en `campos_personalizados`, valores en `cristales.extras`. Se pueden archivar (conservan sus valores) o eliminar (borran sus valores, con confirmación que muestra cuántos registros se afectan). Cambiar el tipo también borra los valores.
- **Listas**: marcas, tipos, ubicaciones y marcas y modelos de vehículo siguen siendo tablas reales (integridad referencial). Se administran en `/administracion/stock/listas`: lo desactivado deja de ofrecerse pero se sigue viendo donde ya está cargado; solo se borra lo que no está en uso.
- **Formularios y ficha** de cristal se arman desde `combinarCampos()`. Editar un cristal solo cambia lo que el formulario envía: un campo oculto conserva su valor (por eso `actualizarCristalSchema` no tiene valores por defecto).
- Una opción de lista propia se guarda por **id**: renombrarla no toca los datos.

## Acceso y sesión

Tabla `usuarios`: `usuario` (único; nombre de usuario en minúsculas, un email también sirve), `nombre`, `password_hash` (`scrypt$sal$clave`), `rol` (`ADMIN` | `EMPLEADO`), `activo`, `ultimo_acceso`.

La cookie `sesion` (httpOnly, sameSite=lax, 8 h) guarda un JWT firmado con `SESSION_SECRET` que solo contiene el id del usuario. En **cada request** se vuelve a leer al usuario en la base: desactivarlo o cambiarle el rol surte efecto de inmediato.

Protección en `src/app.ts`, antes de montar las rutas:
1. **Toda ruta que no es pública** (`esRutaPublica`, `src/lib/rutas.ts`) pasa por `verificarSesion`: valida la cookie, relee al usuario y, si no hay sesión, redirige a `/login`. Como va antes de las rutas, una ruta nueva queda protegida por defecto, sea GET o POST.
2. `/servicios`, `/usuarios` y `/administracion` pasan además por `requerirRol("ADMIN")`. En Órdenes, `/ordenes/cobranzas`, `/ordenes/:id/facturacion`, `/ordenes/:id/cobros` y `/ordenes/:id/sena` también (guardia en `src/rutas/ordenes.ts`).
3. **CSRF:** un POST cuyo `Origin` no es el propio sitio se rechaza con 403 (`src/web/seguridad.ts`); la cookie es `SameSite=Lax`. El webhook de Mercado Pago queda afuera: se valida por firma.

`src/guardia-rutas.test.ts` levanta la app y comprueba las tres cosas para rutas del panel, de Admin y que no existen.

El Empleado solo accede a Panel, Turnos, Stock, Órdenes (sin importes, facturas ni cobros) y Clientes (sin dar beneficios, ni eliminar, ni ver importes). Reglas: nadie puede desactivarse ni cambiarse el rol a sí mismo, y siempre queda al menos un Admin activo.

**Límite de intentos de login.** Tras 5 fallos seguidos, ese nombre de usuario queda bloqueado 15 minutos y se destraba solo (constantes `MAX_FALLOS` y `BLOQUEO_MINUTOS` en `src/modules/usuarios/limite.ts`). Con el bloqueo vigente ni se mira la contraseña: aunque sea correcta hay que esperar. Los fallos se cuentan en la tabla `intentos_login` por nombre de usuario, **exista o no**, así el bloqueo no revela qué cuentas existen. Sin fallos durante 15 minutos el contador vuelve a cero, y un login correcto lo borra. El conteo corre dentro de una transacción con `pg_advisory_xact_lock` por usuario, para que intentos en paralelo no se salten el límite. Cada fallo borra además las filas con más de un día. Límite aceptado: quien conozca un nombre de usuario puede bloquearlo 15 minutos a propósito; no se limita por IP.

## Seña con Mercado Pago

Un turno de un servicio con `precio_base` pide una **seña del 50 %** (en pesos enteros, `calcularSena` en `src/modules/pagos/sena.ts`). Sin precio no hay seña y el turno nace `PENDIENTE` como siempre. La seña no se devuelve nunca; la reserva lo dice y exige una casilla de aceptación (queda registrada en `pagos.acepto_condiciones_en`). Única excepción: un pago cobrado que quedó sin turno.

- **Estado y vencimiento.** El turno nace `ESPERANDO_PAGO` con `vence_en = ahora + 8 min` y un `Pago` `PENDIENTE`. La disponibilidad ignora los `ESPERANDO_PAGO` vencidos, así el horario se libera solo; `liberarVencidos()` (se llama al cargar `/reservar`, la agenda y el inicio) pasa esos turnos a `CANCELADO` y sus pagos a `VENCIDO`.
- **Tabla `pagos`.** `monto`, `estado` (`PENDIENTE`, `APROBADO`, `RECHAZADO`, `VENCIDO`), ids de Mercado Pago (`mp_preferencia_id`, `mp_init_point`, y `mp_pago_id`, **único**), `requiere_devolucion` / `motivo_devolucion` / `devuelto_en`. El id del pago viaja a Mercado Pago como `external_reference`.
- **Flujo.** `reservarTurno` crea turno y pago dentro del lock por servicio → `iniciarCobro` crea la preferencia (Checkout Pro, 8 minutos, sin efectivo ni cajero) y redirige → Mercado Pago devuelve a `/reservar/confirmado`, que **consulta a Mercado Pago** (nunca confía en la URL) → en paralelo llega el webhook `POST /api/mercadopago/webhook` (público, con firma `x-signature` validada). Ambos llaman a `aplicarPagoMp`, que es idempotente y corre dentro del lock del servicio.
- **Decisión sobre un pago** (`decidirPago`, función pura con tests): aprobado a tiempo confirma; aprobado tarde confirma si el horario sigue libre y, si no, queda **para devolver**; también van a devolver el monto distinto, el turno cancelado a mano y el pago duplicado. Los pagos para devolver se ven en el inicio del panel y se marcan con "Ya lo devolví" (la devolución se hace a mano desde Mercado Pago).
- **Turnos cargados por el local.** Quien reserva con una sesión del panel iniciada (botón "Nuevo turno") no paga seña: el turno nace `PENDIENTE`.
- **Configuración.** `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` y `APP_URL` en `.env`. El cliente de Mercado Pago (`src/lib/mercadopago.ts`) usa `fetch`, sin SDK.

## Acceder a VEZZA (cuenta y comprobantes de pago)

Solo Admin, en `/vezza` (menú "Acceder a VEZZA"). VEZZA es quien hizo y mantiene el sistema; el negocio le paga un plan de mantenimiento y este módulo le muestra su cuenta. **El sistema no cobra nada**: el pago (Mercado Pago, transferencia o débito) se hace en el portal de VEZZA.

- **Conexión.** `VEZZA_URL` y `VEZZA_TOKEN` en `.env` (las da VEZZA desde la ficha del cliente → Sistemas). El token nunca sale del servidor. Sin las dos, el módulo avisa que no está configurado y la copia de comprobantes no corre. Cliente en `src/lib/vezza.ts` (`pedirAVezza`, `obtenerCuenta`, `urlDelPortal`), con `fetch` y sin SDK.
- **Cuenta.** `GET /api/sistema-cuenta`: plan, monto, próximo vencimiento, pendientes y últimos pagos. Es solo informativo: si VEZZA no responde, el resto del sistema sigue igual.
- **Pagar en el portal.** El botón es un `POST /vezza/acceder`: el servidor le pide a VEZZA (`POST /api/sistema-acceso`) un link de un solo uso (vale 10 minutos) que deja al dueño adentro del portal sin escribir otra contraseña, y lo redirige con un 303. Solo se sigue un link del propio dominio de VEZZA; si VEZZA no lo da, va a `{VEZZA_URL}/clientes` (el login): un fallo nunca deja al dueño sin camino para pagar.
- **Comprobantes.** VEZZA emite un comprobante (no válido como factura) por cada pago. Este sistema guarda una copia en `vezza_comprobantes` (por número, con la foto de su contenido en `datos`): los pide a `GET /api/sistema-comprobantes?desde={cursor}` al arrancar el servidor, cada 6 horas y cada vez que alguien abre `/vezza` (esperando como mucho 6 segundos; si tarda, se ven los guardados). El cursor vive en `vezza_sincronizacion`. Reglas (`comprobantes.ts`, puras y con tests): se guarda por número, repetir no duplica, **solo puede pasar a anulado** (un anulado nunca vuelve a vigente) y el contenido no cambia nunca. Cada página se guarda en una transacción junto con su cursor. La lista sale de esta base, así que se ve aunque VEZZA esté caído o rechace el token.
- **Imprimir.** `GET /vezza/comprobantes/:numero` arma el comprobante en A4 (layout `impresion`, hoja siempre blanca) con el mismo diseño que el PDF de VEZZA: franja índigo, logo de VEZZA en SVG inline, monto en grande, detalle, aviso de que no es factura y, si está anulado, franja roja y sello en diagonal. Entra en una sola página al imprimir; "Imprimir o guardar como PDF" usa el diálogo del navegador. Un número inexistente da 404.
- **Alerta en el inicio.** Al entrar al panel, el Admin ve arriba del inicio un aviso cuando el pago a VEZZA vence en 3 días o menos (o ya venció), con el botón "Pagar en el portal de VEZZA" (el mismo `POST /vezza/acceder`) y un link a la cuenta. Solo cuentan los planes activos que se pagan a mano (no el débito automático activo); si hay varios, el más urgente. Las reglas son puras (`src/modules/vezza/alerta.ts`); `alerta.service.ts` guarda la cuenta 2 minutos en memoria y la pantalla espera a VEZZA como mucho 2,5 s: si tarda o falla, carga igual, sin la alerta. El Empleado no la ve ni se consulta a VEZZA por él.
- **Pago vencido: ventana en todo el panel.** Si el pago ya venció, cada pantalla del panel (todos los módulos) abre una ventana emergente para abonar el saldo vencido, con el mismo aviso: plan, monto, vencimiento, "Pagar en el portal de VEZZA", "Ver mi cuenta" y "Ahora no". La alerta la carga para todo el panel el middleware `alertaVezzaDelPanel` (`src/rutas/vezza.ts`, montado en `src/app.ts` después de la sesión) en `res.locals.alertaVezza`, y la usan el inicio y el layout del panel (`views/parciales/vezza-vencido.ejs`). Solo para el Admin y solo al abrir una pantalla (GET): un formulario que vuelve con errores no queda tapado; en "Acceder a VEZZA" no aparece (ahí ya está el botón de pagar). Es un `<dialog>`: sin JavaScript se ve abierto y centrado, y `app.js` lo pasa a modal (oscurece la página, toma el foco, Escape lo cierra). "Ahora no" la cierra solo en esa pantalla: vuelve en la siguiente hasta que VEZZA registre el pago.

## Editar y cancelar reservas

- **Código de reserva.** Cada turno tiene `turnos.codigo` (6 caracteres del alfabeto `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, sin 0, O, 1 ni I; único). Se muestra en la página de confirmación ("Guardalo para buscar o cancelar tu reserva") y en la agenda del panel. A los turnos anteriores a esta función la migración les completó un código hexadecimal único.
- **Editar en el panel** (`/turnos/[id]/editar`, cualquier usuario con sesión). Se editan servicio, día y hora, nombre, teléfono, mail, vehículo, patente, cristal, precio y notas de los turnos `Pendiente`, `Confirmado` y `En curso` (no los completados, cancelados, ausentes ni los que esperan el pago). Si cambia el servicio o el horario, `editarTurno` toma el bloqueo por servicio de destino, recalcula la disponibilidad **ignorando el propio turno** y no guarda si el horario no está libre; la hora de fin se recalcula con la duración del servicio. Nunca toca los pagos: la seña pagada no se recalcula. Si cambia el teléfono, el turno pasa al cliente que tenga ese teléfono (o se crea uno) sin pisarle el nombre; si no, nombre y mail se corrigen en la ficha actual.
- **Cancelar en el panel.** La confirmación del botón "Cancelar" avisa cuando el turno tiene una seña cobrada ("no se devuelve automáticamente"). Cancelar libera el horario.
- **"Buscar tu reserva" en `/reservar`.** Un modal con ocho campos opcionales (código, nombre, teléfono, mail, patente, vehículo, servicio y día) que se combinan con "y". Hace falta al menos un dato que identifique: **el servicio y el día solos no alcanzan**. Comparación: código y mail exactos, teléfono por dígitos (uno termina con el otro, mínimo 6), patente sin espacios ni guiones, nombre y vehículo por coincidencia parcial sin tildes (mínimo 3 letras). Se consideran los turnos `Pendiente`, `Confirmado` y `Esperando pago` que empiezan en el futuro. Resultado: ninguna coincidencia, varias (no se muestra nada) o una exacta, con servicio, día, hora, estado y seña pagada, y nombre, teléfono y patente **tapados**; nunca se muestran mail, precio, cristal ni notas, y **ni un dígito del teléfono** (con unos pocos dígitos se podría adivinar el resto y cancelar el turno de otra persona). Es la página `/reservar/buscar` y va por POST, sin datos personales en la dirección.
- **Cancelar desde el portal.** Pide escribir el teléfono **completo** (con código de área; los últimos dígitos solos no alcanzan) o el mail completo de la reserva. Si hay seña pagada, avisa que no se devuelve. El turno queda `Cancelado` con la nota "Cancelado por el cliente el dd/mm hh:mm". Su pago pendiente **no** se marca vencido a propósito: si Mercado Pago lo aprueba después, `decidirPago` lo trata como "turno cancelado" y lo deja para devolver, en vez de reconfirmar el turno. La cancelación toma el mismo bloqueo por servicio que `aplicarPagoMp`, y un turno que espera el pago y ya venció no se puede cancelar.
- **Protecciones.** Tras 5 intentos fallidos de verificación para un mismo turno, 15 minutos de bloqueo (mismas reglas que el login, clave `cancelar:<id>` en `intentos_login`); tope de 30 búsquedas **sin resultado** por minuto en todo el sitio (clave `busqueda:<minuto>`): las búsquedas que sí encuentran una reserva no gastan el tope. Sin una identidad por visitante no se puede evitar que alguien lo agote a propósito: en ese caso el buscador deja de responder por un minuto, pero reservar y el resto del sitio siguen andando. Límite aceptado: quien conozca un dato único de otra persona (por ejemplo su patente) puede ver que tiene un turno vigente y sus datos tapados; para cancelarlo necesita su teléfono o mail.

## Identidad visual

El logo (`public/brand/logo-amarillo.png`) usa **un único color: `#FDDD3D`**, sobre fondo transparente. El resto de la paleta se deriva de ese color:

| Rol | Token | Valor | Uso |
|---|---|---|---|
| Primario | `amarillo-400` / `marca` | `#FDDD3D` | Color exacto del logo. Botones, estado activo, barras de acento. |
| Primario oscuro | `amarillo-600` | `#C49A00` | Hover, bordes. |
| Acento de texto | `amarillo-700` / `acento` | `#8A6500` | Texto o íconos "amarillos" sobre fondo claro (contraste 5.3:1). |
| Secundario | `grafito-900` | `#16171B` | Barra lateral, texto sobre amarillo (13.3:1). |
| Neutros | `grafito-50…950` | | Fondos, bordes, texto secundario. |
| Estados | `exito` / `alerta` / `peligro` | `#2F9E62` / `#D97706` / `#D64545` | Confirmado / stock bajo / cancelado. |

Regla de contraste: el amarillo del logo sobre blanco da **1.35:1**, así que nunca se usa como texto sobre fondo claro. Va como relleno con texto grafito encima, o como texto sobre grafito. Tipografía: Montserrat ExtraBold para títulos (cercana a la geométrica pesada del logo) e Inter para el cuerpo. Hay modo oscuro automático.

### Componentes y adaptación a celular y tablet

Las clases compartidas (`boton`, `input`, `tarjeta`…) están en `src/web/ui.ts` y las piezas de HTML que usan las plantillas en `src/web/componentes.ts`: `encabezado` (barra amarilla junto al título), `estadistica` (tarjeta de resumen con franja de color e icono), `chipIcono`, `insignia`, `aviso`, `vacio`, `campo` (etiqueta + control + error), `botonAccion` (formulario de un botón, con confirmación en dos pasos) y `enlaceBoton`. Los iconos son Lucide en SVG (`src/web/iconos.ts`). Las sombras y el resplandor amarillo del fondo oscuro son tokens en `src/web/estilos.css`.

| Ancho | Navegación | Listas |
|---|---|---|
| Celular (< 768 px) | Barra superior compacta + **barra inferior fija** (Panel, Turnos, Stock, Órdenes y "Más", que abre una hoja con el resto, la página pública y Salir). | Tarjetas, sin scroll horizontal. Los filtros de Stock se pliegan detrás de un botón. |
| Tablet (768–1023 px) | **Riel de iconos** (4 rem) con el nombre en `title` y `aria-label`. | Tarjetas (la tabla necesita más ancho). |
| Escritorio (≥ 1024 px) | Barra lateral completa, con grupos "Operación" y "Gestión". | Tablas. |

El menú se define una sola vez en `src/web/navegacion.ts` y lo usan `views/parciales/barra-lateral.ejs`, `barra-inferior.ejs` y `barra-superior-movil.ejs`. Botones y campos miden 44 px de alto en celular y llevan texto de 16 px para evitar el zoom automático de iOS. Regla para grillas nuevas: en celular usar siempre `grid-cols-1` (o `minmax(0, 1fr)`); sin columnas definidas, la grilla se ensancha con su contenido y aparece scroll horizontal.

## Pantallas

| Ruta | Qué hace |
|---|---|
| `/` | Panel: turnos de hoy, pendientes de confirmar, stock para reponer y cumpleaños de hoy y de la semana. |
| `/turnos?fecha=` | Agenda diaria con tira semanal, horarios libres por servicio, cambio de estado y asignación de cristal. |
| `/stock` | Listado con búsqueda por código o texto, vehículo y año, ubicación y tipo. |
| `/stock/nuevo`, `/stock/[id]`, `/stock/[id]/editar` | Alta, ficha (movimientos e historial) y edición de cristales. |
| `/servicios`, `/servicios/nuevo`, `/servicios/[id]` | Servicios del turnero: tiempos, capacidad y franjas por día. Se pueden pausar o eliminar. |
| `/administracion` | Solo Admin. Cards por módulo. |
| `/vezza`, `/vezza/comprobantes/[número]` | Solo Admin. Cuenta con VEZZA, botón "Pagar en el portal" y comprobantes de pago (lista e impresión). |
| `/administracion/stock` | Solo Admin. Campos de Stock: ver tipos, renombrar, ocultar, reordenar y crear campos propios. |
| `/administracion/stock/listas` | Solo Admin. Listas de Stock: marcas, tipos, ubicaciones, marcas y modelos de vehículo. |
| `/administracion/servicios`, `/administracion/servicios/campos/nuevo`, `/administracion/servicios/campos/[clave]` | Solo Admin. Campos de Servicios: los del sistema (fijos) y los propios (crear, editar, ordenar, archivar y eliminar). |
| `/ordenes` | Órdenes de trabajo: contadores por estado y filtros (estado, tipo, aseguradora, texto). Por defecto, las abiertas. El Admin ve el saldo y el total por cobrar. |
| `/ordenes/nueva`, `/ordenes/[id]`, `/ordenes/[id]/editar` | Alta, ficha (datos, estado, turno; el Admin además factura y cobros) y edición de una orden. |
| `/ordenes/[id]/turno` | Dar turno en la agenda desde la orden. |
| `/ordenes/cobranzas` | Solo Admin. Las señas por confirmar y lo que falta cobrar de trabajos instalados o facturados, por aseguradora, con días desde la factura. |
| `/administracion/ordenes` | Solo Admin. Aseguradoras, proveedores e importación desde Notion. |
| `/clientes`, `/clientes/nuevo`, `/clientes/[id]`, `/clientes/[id]/editar` | Postventa: lista alfabética, alta, ficha con historial y beneficios, y edición. Los beneficios (`/clientes/[id]/beneficios`) y eliminar (`/clientes/[id]/eliminar`) son solo del Admin. |
| `/login` | **Pública.** Ingreso al panel. |
| `/usuarios`, `/usuarios/nuevo` | Solo Admin: alta, rol, activar/desactivar y nueva contraseña. |
| `/reservar` | **Pública.** El cliente elige servicio, día y horario, carga sus datos y, si el servicio tiene precio, paga la seña por Mercado Pago. Incluye "Buscar tu reserva" para ver y cancelar una reserva. |
| `/reservar/buscar` | **Pública.** Buscar una reserva (POST) y cancelarla verificando el teléfono o el mail. |
| `/reservar/confirmado` | **Pública.** Estado del turno y del pago; consulta a Mercado Pago al cargar; muestra el código de reserva. |
| `/turnos/[id]/editar` | Edición de un turno vigente: servicio, día y hora (con la disponibilidad real), datos del cliente, vehículo, cristal, precio y notas. |
| `/api/mercadopago/webhook` | **Pública** (sin sesión): avisos de Mercado Pago, validados por firma. |

Cada sección tiene su router en `src/rutas` y sus plantillas en `views/<sección>`. Las páginas del panel usan el layout con barra lateral (`views/layouts/panel.ejs`) y las públicas `views/layouts/publico.ejs`. Los handlers solo leen el formulario y delegan en `src/modules`. Patrón de formularios: si la validación falla se vuelve a mostrar la página con lo cargado y los errores (422); si sale bien, redirect con un aviso de un solo uso (`src/web/avisos.ts`).

**Estados de un turno:** Pendiente → Confirmado → En curso → Completado (o Cancelado / No vino). Al **completar** un turno que tiene cristal asignado, se registra el egreso de stock vinculado al turno, una sola vez. Si no hay stock, el turno no se completa y se avisa.

## Pendiente

0. Que el cliente pueda **reprogramar** su reserva desde el portal, avisos por mail o WhatsApp al cancelar o editar, y devolución automática de la seña (hoy es a mano desde Mercado Pago).
1. Reservas falsas en servicios **sin precio base**: no cobran seña y no tienen ningún freno (límite por teléfono o IP, o captcha). Además, devolución automática de la seña (hoy se devuelve a mano desde Mercado Pago).
2. Administración de campos para Turnos y clientes (incluye los campos del formulario público `/reservar`). El motor y las pantallas ya están hechos; falta la columna `extras` y decidir qué campos propios ve el público.
   Para renombrar, ocultar o reordenar también los campos del sistema de Servicios hay que reconstruir el formulario de servicios (`views/servicios/formulario.ejs`) sobre el motor.
   Además: limpiar un campo vacío al editar un cristal (hoy un costo vacío no borra el valor guardado).
3. Bloqueos de agenda (feriados, vacaciones) desde el panel. La tabla ya existe y el cálculo de disponibilidad los respeta.
4. Recordatorios de turno por WhatsApp.
5. Si dos servicios comparten el mismo box, agregar una tabla `recursos` y medir la capacidad por recurso en lugar de por servicio.
6. "Olvidé mi contraseña" por email (hoy la resetea un Admin desde Usuarios).
7. Segundo factor (2FA).
8. Resetear una contraseña no cierra las sesiones abiertas (cookie de 8 h); para cortar un acceso de inmediato hay que desactivar al usuario.
