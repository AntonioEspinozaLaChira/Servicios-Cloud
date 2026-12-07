# ðŸ—ï¸ Arquitectura Serverless Mejorada â€” SaaS FacturaciÃ³n ElectrÃ³nica (SUNAT UBL 2.1)

![Arquitectura Serverless Mejorada](./arquitectura_mejorada.svg)

---

## ðŸ”„ Â¿QuÃ© mejorÃ³ respecto a tu arquitectura inicial?

Comparando el diseÃ±o inicial que subiste con el sistema real que construimos y desplegamos, se incorporaron **7 mejoras clave de ingenierÃ­a Cloud**:

| Aspecto | Arquitectura Inicial (Boceto) | Arquitectura Mejorada (Real / Desplegada) |
| :--- | :--- | :--- |
| **1. CÃ³mputo Serverless** | DecÃ­a `Cloud Functions (FaaS)` (incluso con Ã­cono de AWS Lambda). | **Google Cloud Run (`node:20-slim`)** con contenedor portable, mÃºltiples endpoints REST (`/`, `/health`, `/invoice`, `/invoice/:id`), HTTPS administrado y **Scale-to-Zero ($0.00 en reposo)**. |
| **2. Frontend y Desacoplamiento** | Solo un cuadro genÃ©rico de POS. | **POS Web + Ventana de InspecciÃ³n desplegados en Vercel**, con Monitor AsÃ­ncrono, Cola Persistente (`F5`), Ticket 80mm + QR (CatÃ¡logo 06: `0`/`1`) y **cero conexiÃ³n directa a Firestore**. |
| **3. Seguridad e Identidad** | Solo mencionaba Secret Manager conceptualmente. | **IAM + Application Default Credentials (ADC)** en Cloud Run (sin `serviceAccountKey.json` en Git ni Docker), middleware `x-api-key`, reglas de Firestore cerradas a clientes y mÃ³dulo `xmlSigner.js` listo para **Secret Manager** (`CDT_PRIVATE_KEY_PEM` / `CDT_CERT_PEM`). |
| **4. Firma Digital Real** | Solo estaba escrita en texto. | **Firma criptogrÃ¡fica XMLDSig (RSA-SHA256)** implementada en `<ext:UBLExtensions>` + `<cac:Signature>` con certificado X.509 v3 autofirmado de prueba (reemplazable por el CDT oficial sin cambiar cÃ³digo). |
| **5. Flujo de Retorno y Trazabilidad** | El diagrama solo bajaba hacia SUNAT (no mostraba cÃ³mo volvÃ­a el estado al POS). | **Ciclo cerrado completo:** el Worker actualiza **Firestore** con los 4 estados reales (`PENDING_SUNAT_APPROVAL`, `ACCEPTED_BY_SUNAT`, `ACCEPTED_WITH_OBSERVATIONS`, `REJECTED_BY_SUNAT`), y el POS/InspecciÃ³n lo reflejan en vivo vÃ­a polling. |
| **6. Resiliencia del Worker** | Solo decÃ­a "EnvÃ­o Diferido / Worker". | **Background Worker (`worker.js`)** con **control de idempotencia**, diferenciaciÃ³n exacta entre **`ACK`** (aceptada/observada/rechazada por datos) y **`NACK`** (reintento automÃ¡tico ante error tÃ©cnico), generaciÃ³n de **CDR (`ApplicationResponse`)** en aceptadas y **SOAP Fault (sin CDR)** en rechazos. |
| **7. Transparencia MVP vs. Fase 2** | Mezclaba componentes implementados con futuros. | Separa visualmente lo **ya desplegado en producciÃ³n** (Vercel, Cloud Run, Firestore, Pub/Sub) de la **Fase 2** (Cloud Storage para archivo `.zip` a 5+ aÃ±os, Cloud Scheduler para Resumen Diario y DLQ). |

---

## ðŸ“ VersiÃ³n Mermaid (Editable para Informes / DocumentaciÃ³n)

```mermaid
flowchart TD
    POS["ðŸ–¥ï¸ Frontend POS + InspecciÃ³n (Vercel)<br/>Ticket 80mm + QR | Monitor AsÃ­ncrono | Cola Persistente"]
    CR["â˜ï¸ Google Cloud Run â€” Backend API (Node.js / Express)<br/>â€¢ Valida reglas SUNAT (RUC, monto, alerta S/ 700)<br/>â€¢ Genera XML UBL 2.1 + Firma XMLDSig RSA-SHA256<br/>â€¢ Scale-to-Zero (FinOps $0) | x-api-key"]
    SM["ðŸ” IAM / ADC + Secret Manager<br/>CDT X.509 | Clave SOL | Sin JSON en Git"]
    FS[("ðŸ”¥ Cloud Firestore (NoSQL)<br/>Estados reales + XML + CDR / SOAP Fault<br/>(Reglas bloqueadas a clientes)")]
    CS[("ðŸ“¦ Cloud Storage â€” Fase 2<br/>Archivo .zip largo plazo (XML, CDR, PDF)")]
    PS["ðŸ“¬ Cloud Pub/Sub<br/>cola-emision-boletas<br/>RetenciÃ³n 7 dÃ­as + Reentrega automÃ¡tica"]
    WK["âš™ï¸ Background Worker (worker.js)<br/>Idempotencia | ACK (final) vs NACK (reintento)"]
    SN["ðŸ›ï¸ SUNAT / OSE (Simulado en MVP)<br/>Aceptada/Observada â†’ CDR (ApplicationResponse)<br/>Rechazada â†’ SOAP Fault (Sin CDR)"]

    POS -->|"1. HTTPS / JSON + x-api-key"| CR
    CR -.->|"Polling estado + XML / CDR / SOAP Fault"| POS
    CR <-->|"Credenciales seguras"| SM
    CR -->|"2a. Guarda PENDING_SUNAT_APPROVAL"| FS
    CR -.->|"Fase 2: Sube .zip"| CS
    CR -->|"2b. Encola evento asÃ­ncrono"| PS
    PS -->|"3. StreamingPull / Push"| WK
    WK -->|"4. Actualiza estado + CDR / SOAP Fault"| FS
    WK <-->|"5. EnvÃ­o individual (sendBill) â†” Respuesta"| SN

    classDef live fill:#0f172a,stroke:#38bdf8,stroke-width:2px,color:#f8fafc;
    classDef phase2 fill:#1e293b,stroke:#94a3b8,stroke-width:1.5px,stroke-dasharray: 5 5,color:#cbd5e1;
    class POS,CR,SM,FS,PS,WK,SN live;
    class CS phase2;
```

