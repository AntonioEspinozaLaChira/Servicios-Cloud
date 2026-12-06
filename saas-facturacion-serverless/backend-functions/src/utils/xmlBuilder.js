const xml2js = require('xml2js');
const { buildUblInvoiceObject } = require('../schemas/ublSchema');
const { signUblXml } = require('./xmlSigner');

/**
 * Convierte los datos de la factura en un archivo XML UBL 2.1 firmado con XMLDSig (RSA-SHA256)
 */
function generateSignedUBLXML(invoiceData) {
  const ublObject = buildUblInvoiceObject(invoiceData);

  const builder = new xml2js.Builder({
    xmldec: { version: '1.0', encoding: 'UTF-8', standalone: false },
    renderOpts: { pretty: true, indent: '  ', newline: '\n' }
  });

  const rawXml = builder.buildObject(ublObject);
  const { signedXml, digestValue, signatureMode } = signUblXml(rawXml);

  return {
    xmlContent: signedXml,
    digestValue,
    signatureMode
  };
}

function generateUBLXML(invoiceData) {
  return generateSignedUBLXML(invoiceData).xmlContent;
}

module.exports = { generateUBLXML, generateSignedUBLXML };
