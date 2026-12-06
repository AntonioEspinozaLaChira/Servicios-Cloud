# 🖥️ Guía de Sustentación: Frontend POS, Monitor Asíncrono e Inspección
**Proyecto:** SaaS de Facturación Electrónica Serverless (SUNAT UBL 2.1 — Perú)  
**Archivos:** `frontend-pos/index.html` y `frontend-pos/inspeccion.html`

---

## 🎯 1. Pitch de Entrada (20 segundos)

> *"Nuestro Punto de Venta (POS) web está diseñado para que una pequeña empresa emita boletas electrónicas en menos de un segundo **sin bloquear la caja aunque SUNAT esté lenta o caída**.  
> El POS está **100% desacoplado de la base de datos** (no tiene SDK de Firebase ni credenciales expuestas): toda operación pasa por nuestra API segura en **Google Cloud Run**, genera al instante la representación impresa con QR y permite auditar en tiempo real el procesamiento asíncrono desde el **Monitor**, la **Cola de Boletas** y la ventana de **Inspección**."*

---

## 🧩 2. Recorrido Visual del POS (Qué mostrar en pantalla)

| Sección en Pantalla | Qué es | Qué debes destacar al docente |
| :--- | :--- | :--- |
| **1. Cabecera (Barra Superior)** | Selector de entorno (`Cloud Run` / `Localhost`) + semáforo de salud. | El POS verifica disponibilidad en vivo contra `GET /api/v1/health` y puede alternar entre la nube de GCP y entorno local sin tocar código. |
| **2. Emisión de Boleta (Izquierda)** | Correlativo automático sin duplicados, datos del cliente y carrito dinámico de 16 productos. | Permite modificar cantidades, precios y productos en vivo, recalcula **Op. Gravada + IGV 18% + Total**, limpia cliente tras emitir y alerta automáticamente al superar **S/ 700.00** (regla SUNAT). |
| **3. Monitor Asíncrono (Centro-Derecha)** | Stepper de 4 pasos (`POS` → `Firestore` → `Pub/Sub` → `SUNAT`) + cuenta regresiva de **2 minutos (120 s)**. | Hace visible la arquitectura *Event-Driven* mostrando el `Pub/Sub Message ID` y actualizando el estado en tiempo real vía `GET /api/v1/invoice/:id`. |
| **4. Cola de Boletas (Derecha)** | Acumulador (`Boletas: X boletas están en proceso`) + listas de **Aceptadas** y **Rechazadas** + botón **Inspección**. | Permite emitir varias boletas seguidas sin esperar. **Persiste tras recargar (`F5`)** usando `localStorage` y reanuda el seguimiento automáticamente. |
| **5. Ticket Térmico 80 mm vs. XML UBL 2.1 (Abajo Derecha)** | Dos pestañas: **Representación Impresa** (con Código QR SUNAT) y **XML UBL 2.1 Firmado**. | Deja clara la diferencia legal: el **ticket con QR** (tipo doc. `0` o `1`) es solo representación visual para el cliente; el **XML firmado (`<ext:UBLExtensions>`)** es el documento con validez fiscal. |
| **6. Ventana de Inspección (`inspeccion.html`)** | Auditoría detallada de solo lectura en nueva pestaña. | KPIs, filtros por estado, buscador, motivo exacto de SUNAT y visor de **Ver XML**, **Ver CDR** (`ApplicationResponse`) y **Ver SOAP Fault** (en rechazos). |

---

## 🎬 3. Guión de Demostración en Vivo (3 Escenarios Naturales en 3 Minutos)

Con el **POS en `http://localhost:5500`** (apuntando a **Cloud Run**) y el **Worker activo** en consola:

### Escenario A — Boleta Normal Aceptada (`≤ S/ 700.00`)
1. Deja **DNI y Nombre vacíos** (o llena ambos) con el carrito por defecto (`S/ 259.60`).
2. Haz clic en **"Emitir Boleta de Venta a la Nube"**.
3. **Qué muestras:**
   * En menos de 1 segundo aparece el **Ticket Térmico 80 mm** con `CLIENTES VARIOS` y QR tipo doc. `0`.
   * En la pestaña **XML UBL 2.1** muestras `<ext:UBLExtensions>` y `<ds:Signature>` (firma RSA-SHA256).
   * En la **Cola de Boletas** sube a **`1 boleta está en proceso`**.

### Escenario B — Boleta Aceptada con Observaciones (`≤ S/ 700.00` con datos parciales)
1. Sin esperar a que termine la primera, ingresa **solo el Nombre** (ej. `"Sofia"`) y deja el **DNI vacío**, y emite.
2. **Qué muestras:**
   * La caja no se bloquea: ahora la cola muestra **`2 boletas están en proceso`**.
   * Puedes presionar **`F5` (recargar)** para demostrar que **el procesamiento de ambas boletas permanece activo** y no se pierde.

### Escenario C — Boleta Rechazada por SUNAT (`> S/ 700.00` sin DNI/Nombre)
1. Agrega productos (ej. 3 *Set Skincare*) hasta superar **S/ 700.00**.
2. Señala la **alerta roja automática de normativa SUNAT** que aparece en pantalla.
3. Emite sin DNI/Nombre para demostrar qué pasa si un comprobante llega mal a SUNAT.
4. Abre el botón **"Inspección"** (`inspeccion.html`):
   * Al cumplirse los 2 minutos, verás las 3 clasificadas:
     * **Escenario A:** `ACCEPTED_BY_SUNAT` → clic en **Ver CDR** (`R-20123456789-03-B001-...xml`).
     * **Escenario B:** `ACCEPTED_WITH_OBSERVATIONS` (Código `4025`) → clic en **Ver CDR** (incluye `<cbc:Note>`).
     * **Escenario C:** `REJECTED_BY_SUNAT` (Código `2062`) → **sin CDR**, clic en **Ver SOAP Fault** (`<soap-env:Fault>`).

---

## ❓ 4. Preguntas Frecuentes del Docente sobre el POS

| Pregunta | Respuesta Concreta |
| :--- | :--- |
| **¿El POS se conecta directo a Firebase?** | **No.** No tiene ningún SDK ni credenciales de Firestore. Todo pasa por `POST /api/v1/invoice` y `GET /api/v1/invoice/:id` en Cloud Run con `x-api-key`. |
| **¿Por qué el cliente recibe el ticket antes de que SUNAT apruebe?** | Porque el flujo es **asíncrono** (permitido por SUNAT para boletas). Evita colas en caja si SUNAT está lenta o caída; la boleta queda resguardada en Firestore y Pub/Sub. |
| **¿Qué pasa si se cierra o recarga el navegador mientras se procesan boletas?** | La boleta ya está segura en **Firestore y Pub/Sub** (el Worker la procesa igual), y el POS recupera el estado desde `localStorage` y reanuda el polling automáticamente al recargar. |
| **¿Por qué la ventana de Inspección no tiene botón de eliminar?** | Porque cumple un rol de **auditoría de solo lectura**: en facturación electrónica un cajero no debe borrar comprobantes ni ocultar rechazos; los errores se corrigen emitiendo un nuevo correlativo. |
| **¿Por qué el ticket muestra el QR y aparte existe la pestaña XML?** | Porque el ticket térmico (o PDF) es solo la **representación impresa** para el comprador; lo que tiene **validez tributaria ante SUNAT** es el **XML UBL 2.1 firmado** y su **CDR**. |
