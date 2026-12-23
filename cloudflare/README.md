# Worker "jdt" + API de la Oficina de agentes

Un solo worker publica la página y atiende la oficina:

- `https://jdt.technologicsjdt.workers.dev/...` → los archivos de la página, como hoy.
- `https://jdt.technologicsjdt.workers.dev/api/oficina/...` → el enrutador de modelos. No es una página:
  el admin le habla por debajo para que las claves de los modelos nunca lleguen al navegador.

El enrutador prueba los modelos de cada agente en orden; si uno falla, se queda sin cuota o pasó
su límite diario, usa el siguiente.

## Publicar (reemplaza la forma actual de subir el sitio)

1. Deja en `publicado/` (al lado de esta carpeta) los mismos archivos que hoy subes a Cloudflare,
   o cambia `directory` en `wrangler.toml` para que apunte a esa carpeta.
2. Desde `cloudflare/`:

```bash
npx wrangler login
# Solo las claves que tengas; las que falten se saltan solas
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put OPENAI_API_KEY
npx wrangler deploy
```

3. En el admin: **Oficina → Modelos → Probar conexión**. La dirección ya viene puesta (`/api/oficina`).

Revisa en `wrangler.toml` `ALLOWED_EMAILS`: los correos de Firebase que pueden usar la oficina.

## Formato de los modelos

`proveedor:modelo | nombre visible | límite diario` (0 = sin límite). Ejemplos:

```
openrouter:openrouter/free | OpenRouter · router gratis | 50
gemini:gemini-2.5-flash | Gemini Flash | 200
groq:llama-3.3-70b-versatile | Groq Llama 70B | 500
anthropic:claude-sonnet-5-5 | Claude Sonnet (pago) | 0
```

Los modelos gratuitos cambian seguido: si uno deja de existir, el worker pasa al siguiente
y el error queda en la respuesta; cámbialo en el catálogo sin tocar código.
Ojo: los endpoints gratuitos pueden guardar lo que se les envía; no mandes datos de clientes por ellos.

## Reglas de Firestore

Agrega esto dentro de `match /databases/{database}/documents { ... }` (usa la misma
comprobación de admin que ya tienes para `Contactos`):

```
function esAdmin() { return request.auth != null && exists(/databases/$(database)/documents/Admins/$(request.auth.uid)); }
match /Oficina/{docId} { allow read, write: if esAdmin(); }
match /Agentes/{agenteId} {
  allow read, write: if esAdmin();
  match /mensajes/{mensajeId} { allow read, write: if esAdmin(); }
}
match /OficinaTareas/{tareaId} { allow read, write: if esAdmin(); }
// Producción autónoma: las escribe el worker con la cuenta de servicio; en el admin solo se leen.
match /Propuestas/{id} { allow read: if esAdmin(); allow write: if false; }
match /OficinaLecciones/{id} { allow read: if esAdmin(); allow write: if false; }
```

Sin estas reglas la oficina abre en **modo local** (equipo de ejemplo, sin guardar nada).

## Chats, grupos y tareas de equipo: los procesa el worker (no la página)

Antes el navegador llamaba al modelo y guardaba la respuesta: si cerrabas la página o el celular se
bloqueaba, salía «Failed to fetch». Ahora (`conversaciones.js`):

- La página guarda tu mensaje y llama `POST /api/oficina/pedidos` (`{ tipo: "chat", agente }`,
  `{ tipo: "grupo", grupo }` o `{ tipo: "equipo", objetivo, areas }`). El worker crea `OficinaPedidos/{id}`.
- Cada llamada avanza **una fase** (contestar, llamar a alguien del grupo, escribir a otra área, planear,
  un paso de la tarea, el resumen). Con la página abierta, ella pide `POST /pedidos/:id/seguir` hasta
  terminar; si la cierras, el cron sigue con una fase por minuto (ese minuto la producción espera).
- Un pedido tomado queda bloqueado 3 minutos; si una llamada se corta, el cron lo retoma. Si el modelo
  falla 3 veces, queda un aviso en el chat (o en la tarea) y el agente no se queda «trabajando».
- Mientras contesta, el agente queda «trabajando» con «Escribiendo…»: la página muestra los puntitos.
- Andrés y Sara usan el mismo material que antes (errores reales y scripts; la página publicada, leída
  con el binding `ASSETS`) y crean sus tareas directamente en el worker.
- Los textos fijos (reglas de la oficina, del desarrollador y de SEO) viven en
  `JDTTechnologies/wwwroot/js/admin-oficina-textos.js`: los usan la página y el worker.

## Avisos (notificaciones push)

Botón **🔔 Avisos** en la oficina: pide permiso, registra `/firebase-messaging-sw.js` y guarda el token del dispositivo en `Oficina/avisos.tokens`. El worker (`avisos.js`) usa Firebase Cloud Messaging (API HTTP v1) con la misma cuenta de servicio `FIREBASE_SERVICE_ACCOUNT`; no necesita secretos nuevos. Se activa una vez en cada dispositivo (computador, Android, iPhone). Tocar el botón cuando ya está activo manda una prueba (`POST /avisos/prueba`).

Avisa cuando: un agente responde en el chat o en un grupo, termina (o falla) una tarea de equipo, un área le pide algo a otra, hay una propuesta de Reel lista o falló su muestra, el Reel se publicó o no, un cambio de código/SEO quedó listo para revisar o no pasó las pruebas, una muestra de voz está lista y un cambio se aplicó en main.

- La API «Firebase Cloud Messaging API (V1)» debe estar habilitada en el proyecto de Google Cloud (normalmente ya lo está).
- iPhone/iPad: requiere iOS 16.4+ y abrir el panel desde la pantalla de inicio (Compartir → Agregar a inicio). El manifiesto es `admin-manifest.json`.
- Si la página está a la vista, el navegador puede no mostrar el aviso. Los tokens vencidos se borran solos.

## Áreas, grupos y el área de IT (SEO)

- **Áreas** (`Oficina/config.areas`, botón «Áreas»): cada una con nombre, color, líder e **instrucciones del área**
  (las leen todos sus agentes: chats, grupos, tareas, producción y los cambios de código/SEO; no amplían lo que
  pueden tocar). Cada agente elige su área en su ficha. De fábrica: **Contenido** (Dana lidera) e **IT** (Andrés
  lidera, con Sara, la especialista SEO). Se pueden crear todas las que quieras.
- **Tareas de equipo**: van a todas las áreas (o a una, con el selector). El líder de cada área planea su parte,
  cada agente trabaja con lo que entregaron antes (también la otra área) y el jefe general resume.
- **Grupos** (pestaña «Grupos» del panel): uno por área y los que crees tú. Contesta el líder y llama a quien
  haga falta; el desarrollador y la SEO crean sus tareas de verdad. Si el líder necesita algo de otra área se lo
  pide en el grupo «Área ↔ Área» (lo ves) y, si implica trabajo, queda **por aprobar** en «Tareas del equipo».
  Datos: `Oficina/chats` (lista de grupos) y `Agentes/grupo-<id>/mensajes` (no necesita reglas nuevas).
- **SEO de la página** (`destino: "web"` en los cambios): Sara solo puede tocar lo que dice `seo-reglas.mjs`
  (layout público, inicio, robots, sitemap y páginas de servicio `wwwroot/<slug>/index.html`), sin scripts en
  línea, formularios, iframes ni Razor. El worker crea la rama `oficina/seo-<id>` por la API de GitHub;
  `.github/workflows/oficina-seo.yml` (sin secretos) arma la página con `build.mjs` y audita title, description,
  h1, canonical, JSON-LD, sitemap y robots; el worker lee el resultado cada 2 minutos. Al aprobar, el worker
  revisa otra vez la rama y hace el merge a `main` (Cloudflare publica solo).
  **Requisito:** el `GITHUB_TOKEN` del worker debe tener acceso a `JDTTechnologies` con *Contents* de lectura y
  escritura y *Actions* de lectura (un token clásico con `repo` ya lo tiene).

## Producción autónoma (la oficina trabaja sola)

Cada 3 horas, de 6 a. m. a 9 p. m. (cron en `wrangler.toml`), el equipo arma una propuesta de Reel + banner
(`produccion.js`). GitHub Actions la valida con las reglas reales de los scripts de `jdt-contenido`
(`oficina_render.py --validar`); si algo falla, el equipo lo corrige solo. Validada, Actions genera
voz, video y banner como **vista previa** en la rama `oficina-previas` de `jdt-contenido` (sin tocar
main) y la propuesta queda en **Oficina → Bandeja de aprobación** con el video para reproducir y el
banner. Al aprobar, esos mismos archivos pasan a `main` (no se vuelve a renderizar ni a gastar voz).
Al rechazar, tu motivo queda como lección para las siguientes. Las vistas previas se borran a los 14 días.

Topes (opcionales, en Firestore `Oficina/config` → campo `produccion`):
`{ "activa": true, "maxPendientes": 6, "maxPorDia": 6 }`. «Producir ahora» en la bandeja ignora los topes, pero no espera: deja una solicitud en `Oficina/produccion.solicitud`.

El horario ya no está en `wrangler.toml`: se edita en la oficina (botón «Horario») y vive en Firestore
`Oficina/config.produccion` = `{activa, horas: [6, 9, …] (hora de Bogotá), dias: [0 = domingo … 6], maxPorDia,
maxPendientes}`. El turno de cada minuto lo consulta una vez por hora (en los primeros 30 minutos) y arranca al equipo
cuando toca. El único cron del worker es `* * * * *`.

La producción va por etapas para no pasar el límite de peticiones del plan gratis (≈50 por ejecución): el cron de cada
minuto (`* * * * *`) hace UNA etapa y la guarda en la propuesta (`etapa`, `trabajo`): investigar → planear → guion →
banner → revisar → corregir_guion / corregir_banner (máx. 2 vueltas) → validar en GitHub. Si ningún modelo responde,
la etapa se repite en el siguiente turno (máx. 2 reintentos). Una propuesta tarda unos 6 a 10 minutos.

Cada 5 minutos corre además el vigilante: nunca hay dos producciones a la vez (`Oficina/produccion.enCurso`); una
propuesta «produciendo» sin avanzar 15 minutos, o en GitHub (validando, previsualizando, publicando) sin respuesta en 45,
pasa a error con el motivo; los agentes que quedaron «trabajando» (o con error de hace más de 30 min) vuelven a «libre».
Cada propuesta guarda `progreso` (agente, paso, modelo, tiempos y resultado) y la bandeja lo muestra como línea de
tiempo. El chat corta a los 75 s.

### Secretos del worker `jdt` (Cloudflare → jdt → Configuración → Variables y secretos)

| Secreto | Qué es |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | JSON completo de una clave de cuenta de servicio (Firebase → Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada) |
| `GITHUB_TOKEN` | Token de GitHub *fine-grained* con acceso solo a `jdt-contenido` y permiso **Contents: Read and write** (para lanzar los flujos) |
| `OFICINA_SECRETO` | Una contraseña larga inventada; la misma va en GitHub |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY` | Claves de los modelos (las que tengas) |

### Secretos de GitHub en `jdt-contenido` (Settings → Secrets and variables → Actions)

| Secreto | Qué es |
|---|---|
| `OFICINA_SECRETO` | El mismo del worker |
| `ELEVENLABS_API_KEY` | Opcional: sin él, los videos salen con la voz local de respaldo |

## Conectar otros procesos

Cualquier flujo (n8n, GitHub Actions, el agente de contenido) puede mover a un agente en la
oficina escribiendo en `Agentes/{id}` los campos `estado` (`libre`, `trabajando`, `esperando`,
`error`) y `burbuja` (texto corto). La oficina lo muestra en vivo.

---
Primer despliegue automático desde GitHub: 2026-11-29.

## Revisor visual (`revisor-visual.js`)

Tomás califica el guion escrito; este paso mira la pieza ya renderizada. `jdt-contenido` arma una hoja con tres cuadros por
escena y el banner (`borradores/<base>.revision.jpg`) y, al llegar la vista previa, un modelo Gemini con visión la revisa:

- Fallos graves (escena vacía, gancho sin problema, texto encimado o ilegible, cifras inventadas, ortografía, banner fuera de tema)
  o nota menor que 6: la pieza vuelve a Lia o al diseñador y se renderiza otra vez (máx. 2, junto con la inspección de voz).
- Si no se arregla, llega a la bandeja con sus fallos a la vista. Si ningún modelo con visión responde, llega marcada «Sin revisión visual».
- Gasta 1 llamada a Gemini por vista previa. Se apaga en «Horario» (`Oficina/config.revisorVisual.activa`).

## Resumen → Agentes y modelos

- Pantalla: `wwwroot/js/admin-resumen-oficina.js`; las cuentas están aparte en `admin-resumen-calculos.js` (pruebas: `resumen.test.mjs`).
- «Trabajos» y «Tiempo» salen de los pasos guardados en `Propuestas.progreso` y `OficinaTareas.plan`; un paso cuenta máximo 20 minutos.
- «Llamadas» sale de `OficinaUso/{día}` (`GET /uso/dias?dias=14`): el worker cuenta cada respuesta para el modelo y para el agente (`agente_<id>`).
- Los límites son los del catálogo (⚙ → Modelos). OpenRouter muestra además su cuota compartida (`CUPO_OPENROUTER`, 50 al día sin créditos).

## Reglas fijas de la pieza (`reglas-pieza.js`)

El largo de la voz (220 a 340), las marcas de terceros y el cierre («Hablemos de tu proyecto») se comprueban con código:

- El plan del jefe se limpia: los nombres de productos de IA pasan a «la inteligencia artificial» y se quita la frase que pida otro cierre.
- Los jefes y Tomás reciben el largo ya medido. Sus pedidos falsos (voz que sí cumple) o imposibles (nombrar marcas, otro cierre)
  se descartan y quedan anotados en el progreso como «descartado».
- Si Tomás bajó la nota solo por pedidos así, califica una vez más en lugar de gastar una vuelta de correcciones.
- La lista de marcas y el rango son copia de `sincronia.py` y `oficina_render.py` (jdt-contenido): si cambian allá, cambia aquí.

## Agente desarrollador (cambios de código de jdt-contenido)

`desarrollo.js`. Un agente con rol «Desarrollador de software» (o id `desarrollador`) da soporte a los scripts:

- **Cuándo trabaja:** cuando rechazas una propuesta con motivo (él decide si es de código o de contenido),
  cuando la vista previa se cae por un error de los scripts, los lunes a las 10 a. m. (revisión de tendencias;
  se cambia o apaga con `Oficina/config.desarrollo = { tendencias, dia, hora }`) y cuando le pides algo en
  su chat (el chat responde en JSON y, si es un cambio concreto, llama `POST /cambios` con `origen: "chat"`).
- **Dónde se ve:** si el cambio viene de una propuesta (rechazo o script que falló) aparece dentro de esa
  propuesta en la bandeja, y la propuesta sigue en «Activas» mientras el cambio está abierto. Si se pidió en
  el chat o por tendencias, aparece como tarea en «Tareas del equipo».
- **Cómo:** una etapa por turno del cron, solo si la producción de contenido no gastó ese turno.
  Analiza → propone cambios `{archivo, buscar, reemplazar}` sobre una lista cerrada de scripts y `tests/test_*.py`
  (el worker comprueba que cada `buscar` exista una sola vez) → GitHub (`oficina-cambio.yml`) lo prueba en la
  rama `oficina/cambio-<id>` → tú apruebas o rechazas. Si las pruebas fallan, corrige solo (máx. 3 vueltas).
- **Muestra:** si el cambio toca voz, Reel o banner (`ARCHIVOS_MUESTRA`), el worker manda además la propuesta
  que originó el cambio (o la más reciente con guion y banner). GitHub la renderiza con el código nuevo, en la
  misma máquina sin secretos (por eso la voz es la local, sin ElevenLabs), y la deja en
  `oficina-previas/previas/cambio-<id>/`. La tarjeta del cambio muestra el video y el banner antes de aprobar.
  Si la muestra falla, el cambio igual queda listo y se ve el motivo.
- **Muestra sin cambio:** si en el chat le pides oír o ver una prueba («genera una prueba del audio»), el chat responde
  `generar_muestra: true` y llama `POST /cambios` con `tipo: "muestra"` y `voz: "local" | "elevenlabs"`. No toca código:
  se manda al flujo de vista previa (`oficina-previa`, código de main) con `sin_elevenlabs` según la voz, y la tarea
  (`tipoTarea: "muestra"`, estado `cambio_mostrado`) trae el audio solo, el Reel y el banner. «Generar otra» la repite.
- **Al aprobar:** pasa a Claude-testing, main y SandBox. ChatGPT-testing nunca se toca. Al rechazar se borra la rama
  y el motivo queda como lección (`OficinaLecciones`, tipo `codigo`).
- Los cambios se guardan en `Propuestas` con `clase: "cambio"` y estados `cambio_*`: no necesitan reglas nuevas de Firestore.
- El flujo de producción se edita en el botón «Flujo» del admin (`Oficina/config.flujo.pasos`): los 5 pasos base van siempre y en orden; entre ellos se pueden meter otros agentes (`{agente: id}`) que dejan notas para los pasos siguientes. Cada propuesta congela su flujo al abrirse.
- Las reglas generales de los agentes y las extra del desarrollador se editan en el botón «Reglas» del admin (`Oficina/config.reglas`); vacías = las de fábrica.
- Rutas: `POST /cambios`, `POST /cambios/:id/aprobar|rechazar`; avisos de GitHub: `/cambio-probado`, `/cambio-aplicado`.
