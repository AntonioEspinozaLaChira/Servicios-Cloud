const { PubSub } = require('@google-cloud/pubsub');
const path = require('path');
const { db } = require('./utils/firebase');

const fs = require('fs');

// Apuntar con ruta absoluta al archivo de credenciales si existe en local
const keyPath = path.resolve(__dirname, '../serviceAccountKey.json');
const pubSubOptions = {
  projectId: process.env.GCP_PROJECT_ID || "saas-facturacion-peru-6b3e3"
};

if (fs.existsSync(keyPath)) {
  pubSubOptions.keyFilename = keyPath;
}

const pubSubClient = new PubSub(pubSubOptions);

const SUBSCRIPTION_NAME = 'cola-emision-boletas-sub';
const FINAL_STATUSES = ['ACCEPTED_BY_SUNAT', 'ACCEPTED_WITH_OBSERVATIONS', 'REJECTED_BY_SUNAT'];
// Control en memoria para que la simulación de error técnico falle 1 vez (NACK) y se recupere en el reintento automático
const simulatedRetriesDone = new Set();

/**
 * Genera el XML de Constancia de Recepción (CDR - ApplicationResponse UBL) simulado
 * para comprobantes ACEPTADOS o ACEPTADOS CON OBSERVACIONES.
 */
function buildSimulatedCdrXml(payload, validationResult, ruc) {
  const now = new Date();
  const responseDate = now.toISOString().split('T')[0];
  const responseTime = now.toISOString().split('T')[1].substring(0, 8);
  const observationTag =
    validationResult.status === 'ACCEPTED_WITH_OBSERVATIONS'
      ? `\n  <cbc:Note>Código ${validationResult.sunatResponseCode} - ${validationResult.sunatResponseMessage}</cbc:Note>`
      : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:UBLVersionID>2.0</cbc:UBLVersionID>
  <cbc:CustomizationID>1.0</cbc:CustomizationID>
  <cbc:ID>CDR-${payload.invoiceID}</cbc:ID>
  <cbc:IssueDate>${payload.issueDate || responseDate}</cbc:IssueDate>
  <cbc:ResponseDate>${responseDate}</cbc:ResponseDate>
  <cbc:ResponseTime>${responseTime}</cbc:ResponseTime>${observationTag}
  <cac:SenderParty>
    <cac:PartyIdentification>
      <cbc:ID>20131312955</cbc:ID>
    </cac:PartyIdentification>
  </cac:SenderParty>
  <cac:ReceiverParty>
    <cac:PartyIdentification>
      <cbc:ID>${ruc}</cbc:ID>
    </cac:PartyIdentification>
  </cac:ReceiverParty>
  <cac:DocumentResponse>
    <cac:Response>
      <cbc:ReferenceID>${payload.invoiceID}</cbc:ReferenceID>
      <cbc:ResponseCode>0</cbc:ResponseCode>
      <cbc:Description>${validationResult.sunatResponseMessage}</cbc:Description>
    </cac:Response>
  </cac:DocumentResponse>
</ApplicationResponse>`;
}

/**
 * Genera el XML SOAP Fault simulado cuando SUNAT RECHAZA un comprobante (sin emitir CDR).
 */
function buildSimulatedSoapFaultXml(payload, validationResult) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/">
  <soap-env:Body>
    <soap-env:Fault>
      <faultcode>soap-env:Client.${validationResult.sunatResponseCode}</faultcode>
      <faultstring>${validationResult.sunatResponseMessage}</faultstring>
      <detail>
        <message>Comprobante ${payload.invoiceID} rechazado por reglas de negocio SUNAT (Sin CDR). Corrija los datos y emita un nuevo correlativo.</message>
      </detail>
    </soap-env:Fault>
  </soap-env:Body>
</soap-env:Envelope>`;
}

/**
 * Evalúa reglas de negocio tributarias simulando la validación de SUNAT/OSE:
 * - Aceptado / Con Observaciones -> Devuelve CDR XML (ApplicationResponse).
 * - Rechazado (2xxx-3xxx) -> Devuelve SOAP Fault XML (sin CDR).
 * - Error técnico transitorio -> Lanza excepción para que Pub/Sub reintente con NACK.
 */
function evaluateSunatValidation(payload, docData = {}) {
  const simMode = payload.simulationMode || 'NORMAL';

  if (payload.simulateTechnicalError === true || (simMode === 'TECHNICAL_ERROR' && !simulatedRetriesDone.has(payload.invoiceID))) {
    if (simMode === 'TECHNICAL_ERROR') simulatedRetriesDone.add(payload.invoiceID);
    throw new Error('SUNAT_TECHNICAL_ERROR_0130: Servicio SOAP temporalmente no disponible (reintento requerido).');
  }

  const ruc = String(payload.supplierRuc || docData.supplierRuc || '').trim();
  const total = Number(payload.totalPayable ?? docData.totalPayable ?? 0);
  const customerId = String(docData.customerId || '').trim();
  const customerName = String(docData.customerName || '').trim();

  const hasCustomerId = /^\d{8,12}$/.test(customerId);
  const hasCustomerName = customerName.length >= 2 && customerName.toUpperCase() !== 'CLIENTES VARIOS';
  const hasPartialCustomerIdentity = (hasCustomerId && !hasCustomerName) || (!hasCustomerId && hasCustomerName);

  let result;
  if (simMode === 'REJECTED') {
    result = {
      status: 'REJECTED_BY_SUNAT',
      sunatResponseCode: '2062',
      sunatResponseMessage: 'Rechazado por SUNAT (Simulado): El comprobante no cumple con la validación tributaria del receptor/importe.'
    };
  } else if (!/^\d{11}$/.test(ruc)) {
    result = {
      status: 'REJECTED_BY_SUNAT',
      sunatResponseCode: '2010',
      sunatResponseMessage: 'Rechazado por SUNAT: RUC del emisor inválido (debe tener 11 dígitos).'
    };
  } else if (total <= 0) {
    result = {
      status: 'REJECTED_BY_SUNAT',
      sunatResponseCode: '2025',
      sunatResponseMessage: 'Rechazado por SUNAT: El monto total del comprobante debe ser mayor a 0.'
    };
  } else if (total > 700 && (!hasCustomerId || !hasCustomerName)) {
    result = {
      status: 'REJECTED_BY_SUNAT',
      sunatResponseCode: '2062',
      sunatResponseMessage: 'Rechazado por SUNAT: Boleta mayor a S/ 700.00 sin documento de identidad y nombre válido del cliente.'
    };
  } else if (payload.simulateObservation === true || simMode === 'OBSERVATION') {
    result = {
      status: 'ACCEPTED_WITH_OBSERVATIONS',
      sunatResponseCode: '4000',
      sunatResponseMessage: 'Aceptado con observaciones por SUNAT: Verificar catálogo de unidad de medida.'
    };
  } else if (total <= 700 && hasPartialCustomerIdentity) {
    result = {
      status: 'ACCEPTED_WITH_OBSERVATIONS',
      sunatResponseCode: '4025',
      sunatResponseMessage: 'Aceptado con observaciones por SUNAT: Identificación parcial del cliente (se registró solo Nombre o solo DNI en boleta <= S/ 700.00).'
    };
  } else {
    result = {
      status: 'ACCEPTED_BY_SUNAT',
      sunatResponseCode: '0',
      sunatResponseMessage: `La Boleta de Venta ${payload.invoiceID} ha sido aceptada por SUNAT.`
    };
  }

  if (result.status === 'REJECTED_BY_SUNAT') {
    return {
      ...result,
      cdrFileName: null,
      cdrXml: null,
      soapFaultXml: buildSimulatedSoapFaultXml(payload, result)
    };
  }

  return {
    ...result,
    cdrFileName: `R-${ruc}-03-${payload.invoiceID}.xml`,
    cdrXml: buildSimulatedCdrXml(payload, result, ruc),
    soapFaultXml: null
  };
}

function listenForInvoices() {
  const subscription = pubSubClient.subscription(SUBSCRIPTION_NAME);

  console.log(`[WORKER] Escuchando mensajes en la suscripción: ${SUBSCRIPTION_NAME}...`);

  // Evento que se dispara cada vez que llega un mensaje nuevo a la cola
  subscription.on('message', async (message) => {
    try {
      // 1. Decodificar el contenido del mensaje
      const dataBuffer = message.data;
      const payload = JSON.parse(dataBuffer.toString());

      // 2. Control de Idempotencia: evitar reprocesar comprobantes que ya tienen estado final en Firestore
      const invoiceRef = db.collection('invoices').doc(payload.invoiceID);
      const existingSnap = await invoiceRef.get();
      const existingData = existingSnap.exists ? existingSnap.data() : {};

      if (existingSnap.exists && FINAL_STATUSES.includes(existingData.status)) {
        console.log(`[IDEMPOTENCIA] Comprobante ${payload.invoiceID} ya fue procesado con estado '${existingData.status}'. Confirmando ACK sin duplicar envío.`);
        message.ack();
        return;
      }

      console.log(`\n============================================================`);
      console.log(`[WORKER] Mensaje recibido desde Google Cloud Pub/Sub:`);
      console.log(` - Message ID: ${message.id}`);
      console.log(` - Factura / Boleta ID: ${payload.invoiceID}`);
      console.log(` - Monto total a pagar: S/ ${payload.totalPayable}`);
      console.log(`------------------------------------------------------------`);
      console.log(`[WORKER] MANTENIENDO EL MENSAJE EN COLA DURANTE 2 MINUTOS (120s)`);
      console.log(`[WORKER] Puedes visualizar el mensaje en la consola de Google Cloud Pub/Sub.`);
      console.log(`============================================================`);

      // Demora controlada de 120 segundos (2 minutos) con logs cada 10 segundos
      for (let segundos = 120; segundos > 0; segundos -= 10) {
        console.log(`[WORKER] Procesando con SUNAT... quedan ${segundos} segundos.`);
        await new Promise((resolve) => setTimeout(resolve, 10000));
      }

      console.log(`\n[WORKER] ¡Tiempo cumplido! Evaluando reglas tributarias ante SUNAT (simulado)...`);
      const validationResult = evaluateSunatValidation(payload, existingData);

      // 3. Actualizar el estado final en Firestore con CDR (si aceptado) o SOAP Fault (si rechazado)
      await invoiceRef.update({
        status: validationResult.status,
        sunatResponseCode: validationResult.sunatResponseCode,
        sunatResponseMessage: validationResult.sunatResponseMessage,
        cdrFileName: validationResult.cdrFileName,
        cdrXml: validationResult.cdrXml,
        soapFaultXml: validationResult.soapFaultXml,
        processedAt: new Date().toISOString(),
        pubSubMessageId: message.id
      });

      if (validationResult.cdrFileName) {
        console.log(`[CDR] Constancia de Recepción generada: ${validationResult.cdrFileName}`);
      } else {
        console.log(`[SOAP FAULT] Comprobante rechazado sin CDR (Código ${validationResult.sunatResponseCode}).`);
      }
      console.log(`[FIRESTORE] Estado de la boleta ${payload.invoiceID} actualizado a '${validationResult.status}'.`);

      // 4. Confirmar (ACK) el mensaje tanto si fue aceptado como si fue rechazado por error de datos
      //    (evita bucles infinitos de reintento cuando el rechazo es de negocio; el emisor debe corregir y emitir un nuevo correlativo)
      message.ack();
      console.log(`[WORKER] Mensaje ${message.id} confirmado (ACK) y retirado de la cola de Pub/Sub.\n`);

    } catch (error) {
      // Error técnico transitorio (red, caída SOAP SUNAT, Firestore no disponible): NACK para que Pub/Sub reintente automáticamente
      console.error('[WORKER ERROR] Fallo técnico transitorio al procesar el mensaje:', error.message);
      console.warn(`[WORKER] Devolviendo mensaje ${message.id} a Pub/Sub mediante NACK para reintento automático.`);
      message.nack();
    }
  });

  // Manejo de errores en la suscripción
  subscription.on('error', (error) => {
    console.error('[SUBSCRIPTION ERROR]:', error.message);
  });
}

if (require.main === module) {
  listenForInvoices();
}

module.exports = { evaluateSunatValidation, buildSimulatedCdrXml, buildSimulatedSoapFaultXml };
