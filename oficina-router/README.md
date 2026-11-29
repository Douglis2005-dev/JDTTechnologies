# Enrutador de la Oficina de agentes (Cloudflare Worker)

Reparte las peticiones de la oficina (`/admin#oficina`) entre varios proveedores de IA.
Cada agente tiene una cadena de modelos en orden; si uno falla, se queda sin cuota o
pasó su límite diario, el worker usa el siguiente. Las claves nunca llegan al navegador.

## Desplegar (una vez)

```bash
cd oficina-router
npx wrangler login
# Solo las claves que tengas; las que falten se saltan solas
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put OPENAI_API_KEY
# Opcional, para contar el uso diario por modelo:
npx wrangler kv namespace create USO   # y pega el id en wrangler.toml
npx wrangler deploy
```

Antes de desplegar revisa en `wrangler.toml`:
- `ALLOWED_EMAILS`: correos de Firebase que pueden usar la oficina.
- `ALLOWED_ORIGINS`: dominios desde donde abres el admin.

Luego, en el admin: **Oficina → ⚙ Modelos**, pega la URL del worker
(`https://jdt-oficina.TU-CUENTA.workers.dev`) y pulsa **Probar conexión**.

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
```

Sin estas reglas la oficina abre en **modo local** (equipo de ejemplo, sin guardar nada).

## Conectar otros procesos

Cualquier flujo (n8n, GitHub Actions, el agente de contenido) puede mover a un agente en la
oficina escribiendo en `Agentes/{id}` los campos `estado` (`libre`, `trabajando`, `esperando`,
`error`) y `burbuja` (texto corto). La oficina lo muestra en vivo.
