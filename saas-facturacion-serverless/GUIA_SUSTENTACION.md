# 🎓 Guía de Sustentación del Proyecto
## SaaS de Facturación Electrónica Serverless (SUNAT UBL 2.1)

---

### 1. Resumen Ejecutivo del Proyecto
- **Curso:** Servicios Cloud / Arquitectura en la Nube
- **Objetivo:** Desarrollar una solución cloud asíncrona y serverless para la emisión y validación de boletas electrónicas bajo el estándar **UBL 2.1 de SUNAT (Perú)**.
- **Problema que resuelve:** Evitar que los sistemas de Punto de Venta (POS) en tiendas físicas se bloqueen o sufran caídas debido a la latencia o inestabilidad de los servidores de SUNAT.

---

### 2. Arquitectura del Sistema (Event-Driven Architecture)

```mermaid
sequenceDiagram
    autonumber
    actor Cajero as 🖥️ Punto de Venta (POS)
    participant API as 🌐 API Gateway (Express / Cloud Run)
    participant DB as 🗄️ Firestore (NoSQL Database)
    participant PubSub as 📬 Cloud Pub/Sub (Cola de Mensajería)
    participant Worker as ⚙️ Background Worker (Validador SUNAT)

    Cajero->>API: POST /api/v1/invoice (Payload JSON con API Key)
    API->>API: Valida datos y genera XML UBL 2.1
    API->>DB: Guarda documento con status: 'PENDING_SUNAT_APPROVAL'
    API->>PubSub: Encola mensaje en 'cola-emision-boletas'
    API-->>Cajero: 200 OK con pubSubMessageId y XML generado
    Cajero->>Cajero: Genera Ticket Térmico con Código QR oficial

    PubSub->>Worker: Despacha mensaje asíncrono
    Note over Worker: Simula validación y firma tributaria
    Worker->>DB: Actualiza status: 'ACCEPTED_BY_SUNAT'
    Worker->>PubSub: Confirma mensaje (message.ack()) -> Se retira de la cola

    Cajero->>API: GET /api/v1/invoice/:id (Consulta de estado)
    API->>DB: Lee comprobante
    API-->>Cajero: 200 OK con status 'ACCEPTED_BY_SUNAT'
```

---

### 3. Stack Tecnológico Utilizado
- **Frontend POS:** HTML5, Tailwind CSS, JavaScript Vanilla (Monitoreo asíncrono, ticket 80mm y QR SUNAT).
- **Backend API:** Node.js, Express.js (CORS habilitado, endpoints POST y GET).
- **Mensajería Asíncrona:** Google Cloud Pub/Sub (Tópico: `cola-emision-boletas`, Suscripción: `cola-emision-boletas-sub`).
- **Base de Datos NoSQL:** Google Cloud Firestore (Colección: `invoices`).
- **Procesador de Fondo (Worker):** Worker Daemon con StreamingPull de Pub/Sub.
- **Infraestructura como Código (IaC):** Scripts `setup-gcp.ps1`, `setup-gcp.sh` y `Dockerfile` (Google Cloud Run).

---

### 4. Pasos para la Demostración en Vivo ante el Jurado

1. **Venta en el POS:**
   - Abre `frontend-pos/index.html` en el navegador.
   - Ingresa un DNI y un Nombre de cliente.
   - Haz clic en **"Emitir Boleta de Venta a la Nube"**.
   - Muestra cómo de inmediato se genera el Ticket Térmico de 80mm con su Código QR oficial y el estado pasa a **PENDIENTE**.

2. **Evidencia en Google Cloud Console:**
   - Abre la consola de GCP en la suscripción `cola-emision-boletas-sub`.
   - Muestra en la pestaña **Métricas** el pico de mensajes retenidos en cola.
   - En la pestaña **Mensajes**, haz clic en **Extraer (Pull)** para mostrar el JSON con el XML UBL 2.1 en la nube.

3. **Confirmación y Cierre de Ciclo:**
   - El worker extrae el mensaje, simula la validación tributaria y actualiza Firestore.
   - El POS detecta el cambio automáticamente y el semáforo cambia a **🟢 ACCEPTED_BY_SUNAT**.

---

### 5. Preguntas Clave del Jurado y Respuestas

- **¿Por qué usar Pub/Sub y no llamadas directas a SUNAT?**
  *Porque las llamadas HTTP directas son síncronas y bloqueantes. Si SUNAT tiene alta latencia o se cae, la caja de la tienda se congelaría. Pub/Sub desacopla temporalmente la venta y garantiza que la emisión tome menos de 200ms.*

- **¿Por qué guardar en Firestore antes de encolar en Pub/Sub?**
  *Por tolerancia a fallos. Si la conexión de red fallara al intentar publicar en la cola, el comprobante ya quedó asentado en la base de datos para posterior conciliación o auditoría.*

- **¿Por qué es una arquitectura Serverless?**
  *Porque los componentes principales (Cloud Pub/Sub y Cloud Firestore) no requieren gestión de servidores físicos y escalan por demanda. Además, el backend está contenerizado con Dockerfile listo para escalar a 0 en Google Cloud Run.*

---

### 6. Cumplimiento Tributario (SUNAT Perú) y Manejo de Errores

#### A. Validez Fiscal vs. Representación Impresa y Certificado Digital (CDT)
- **Validez Legal:** Ante SUNAT, el único documento con validez tributaria es el **XML UBL 2.1 firmado digitalmente** (XMLDSig) junto con su **CDR (Constancia de Recepción)**.
- **Representación Impresa:** El ticket térmico de 80 mm (o PDF) mostrado en el POS es únicamente una **representación visual** con los datos mínimos obligatorios y el **código QR SUNAT** para consulta ciudadana.
- **Alcance del CDT en este prototipo:** El backend (`utils/xmlSigner.js`) **sí aplica firma digital criptográfica XMLDSig (RSA-SHA256)** inyectando `<ext:UBLExtensions>`, `<ds:DigestValue>`, `<ds:SignatureValue>`, `<ds:X509Certificate>` y `<cac:Signature>` con un **certificado X.509 v3 autofirmado de prueba (sandbox)** en memoria. Para producción, el mismo módulo lee automáticamente el CDT oficial (`CDT_PRIVATE_KEY_PEM` y `CDT_CERT_PEM`) inyectado desde **Google Cloud Secret Manager** sin modificar una sola línea de código.

#### B. Validación del Umbral Legal (S/ 700.00)
- Tanto el POS como el endpoint `POST /api/v1/invoice` validan que, cuando una **Boleta de Venta (`03`) supera S/ 700.00**, sea obligatorio incluir un **DNI/CE válido (8 a 12 dígitos)** y el **nombre completo del cliente**, evitando rechazos posteriores por parte de SUNAT.

#### C. Ciclo de Vida de Estados en Firestore y Envío Diferido
El documento en `invoices/{invoiceID}` registra el estado real del comprobante junto con `sunatResponseCode` y `sunatResponseMessage`:
1. `PENDING_SUNAT_APPROVAL`: Guardado y encolado en Pub/Sub (venta entregada al cliente sin esperar a SUNAT).
2. `ACCEPTED_BY_SUNAT`: Validado y aceptado (`código 0`).
3. `ACCEPTED_WITH_OBSERVATIONS`: Aceptado con advertencias no bloqueantes.
4. `REJECTED_BY_SUNAT`: Rechazado por error de datos/negocio.
- **¿Qué pasa ante un rechazo?** El Worker guarda el motivo en Firestore y ejecuta `message.ack()` para **evitar bucles infinitos de reintento**; el emisor debe corregir el dato y emitir una **nueva boleta** con nuevo correlativo.
- **Envío individual vs. Resumen Diario:** El sistema actual realiza envío individual diferido vía Pub/Sub; en producción, esta misma cola y Firestore permiten acoplar un **Cloud Scheduler** nocturno para generar y enviar el **Resumen Diario de Boletas (RC)** dentro del plazo legal.

#### D. Resiliencia, Reintentos e Idempotencia
- **Errores técnicos transitorios:** Si falla la red o Firestore, el Worker ejecuta `message.nack()` para que Google Cloud Pub/Sub reintente la entrega automáticamente (retención nativa de hasta 7 días; extensible con *Dead Letter Queue* / DLQ).
- **Idempotencia:** Antes de procesar, el Worker consulta Firestore; si el comprobante ya se encuentra en un estado final (`ACCEPTED_BY_SUNAT`, `ACCEPTED_WITH_OBSERVATIONS` o `REJECTED_BY_SUNAT`), confirma `ack()` sin duplicar el envío.

---

### 7. Modelo de Responsabilidad Compartida ante SUNAT
Aunque la plataforma SaaS automatiza la generación del XML UBL 2.1, el encolamiento, el reintento y el resguardo en la nube, **el único responsable legal y tributario ante la SUNAT sigue siendo el emisor (comercio/contribuyente)**:
- **Responsabilidad del Emisor (Comercio):** Mantener vigente su Certificado Digital Tributario (CDT), custodiar su Clave SOL y usuario secundario, garantizar la veracidad de los datos facturados y supervisar el estado final de sus comprobantes dentro del plazo legal.
- **Responsabilidad de la Plataforma SaaS:** Garantizar la disponibilidad del servicio serverless, la integridad de los mensajes en Pub/Sub, el aislamiento de credenciales mediante Secret Manager/IAM y las alertas oportunas ante rechazos o vencimientos.


