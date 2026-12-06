const crypto = require('crypto');

let cachedCredentials = null;

// --- Utilidades ASN.1 / DER mínimas para emitir un certificado X.509 v3 autofirmado de prueba sin depender de binarios externos ---
function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derInteger(buf) {
  let b = Buffer.isBuffer(buf) ? buf : Buffer.from([buf]);
  while (b.length > 1 && b[0] === 0x00 && (b[1] & 0x80) === 0) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0x00]), b]);
  return derWrap(0x02, b);
}

function derBitString(buf) {
  return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    const tmp = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      tmp.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    out.push(...tmp);
  }
  return derWrap(0x06, Buffer.from(out));
}

function derSequence(items) {
  return derWrap(0x30, Buffer.concat(items));
}

function derSet(items) {
  return derWrap(0x31, Buffer.concat(items));
}

function derUtf8(str) {
  return derWrap(0x0c, Buffer.from(str, 'utf8'));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const s =
    String(date.getUTCFullYear()).slice(-2) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  return derWrap(0x17, Buffer.from(s, 'ascii'));
}

function buildSelfSignedX509Cert(privateKey, publicKey) {
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const sha256WithRsaOid = derSequence([derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])]);

  const rdn = (oid, val) => derSet([derSequence([derOid(oid), derUtf8(val)])]);
  const subjectAndIssuer = derSequence([
    rdn('2.5.4.6', 'PE'),
    rdn('2.5.4.10', 'Boutique Cosmeticos Peru SAC (CDT Prueba)'),
    rdn('2.5.4.3', 'CDT-SANDBOX-20123456789')
  ]);

  const now = new Date();
  const nextYear = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  const validity = derSequence([derUtcTime(now), derUtcTime(nextYear)]);

  const version = derWrap(0xa0, derInteger(2)); // X.509 v3
  const serial = derInteger(crypto.randomBytes(8));

  const tbsCertificate = derSequence([
    version,
    serial,
    sha256WithRsaOid,
    subjectAndIssuer,
    validity,
    subjectAndIssuer,
    spkiDer
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([tbsCertificate, sha256WithRsaOid, derBitString(signature)]);
  return certDer.toString('base64');
}

/**
 * Obtiene el par de llaves y certificado X.509:
 * - En producción: lee CDT_PRIVATE_KEY_PEM y CDT_CERT_PEM (inyectados desde Google Cloud Secret Manager).
 * - En modo académico/sandbox: genera un certificado X.509 v3 RSA-2048 autofirmado en memoria.
 */
function getSigningCredentials() {
  if (cachedCredentials) return cachedCredentials;

  const envKey = process.env.CDT_PRIVATE_KEY_PEM;
  const envCert = process.env.CDT_CERT_PEM;

  if (envKey && envCert) {
    const cleanCertBase64 = envCert
      .replace(/-----BEGIN CERTIFICATE-----/g, '')
      .replace(/-----END CERTIFICATE-----/g, '')
      .replace(/\s+/g, '');
    cachedCredentials = {
      privateKey: crypto.createPrivateKey(envKey),
      certBase64: cleanCertBase64,
      signatureMode: 'SECRET_MANAGER_CDT'
    };
    console.log('[XML-SIGNER] Certificado CDT cargado desde variables de entorno / Secret Manager.');
    return cachedCredentials;
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const certBase64 = buildSelfSignedX509Cert(privateKey, publicKey);

  cachedCredentials = {
    privateKey,
    certBase64,
    signatureMode: 'SANDBOX_SELF_SIGNED_CDT'
  };
  console.log('[XML-SIGNER] Certificado CDT de prueba (X.509 v3 RSA-2048 autofirmado) inicializado en memoria.');
  return cachedCredentials;
}

/**
 * Aplica firma digital XMLDSig (RSA-SHA256) e inyecta el bloque oficial <ext:UBLExtensions> en el XML UBL 2.1.
 */
function signUblXml(rawXml) {
  const { privateKey, certBase64, signatureMode } = getSigningCredentials();

  // 1. Huella digital SHA-256 (DigestValue) del documento XML sin firma
  const canonicalPayload = rawXml.replace(/\r\n/g, '\n').trim();
  const digestValue = crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('base64');

  // 2. Bloque SignedInfo estándar W3C XMLDSig (RSA-SHA256)
  const signedInfo =
`<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">
  <ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>
  <ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>
  <ds:Reference URI="">
    <ds:Transforms>
      <ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/>
    </ds:Transforms>
    <ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
    <ds:DigestValue>${digestValue}</ds:DigestValue>
  </ds:Reference>
</ds:SignedInfo>`;

  // 3. Firma criptográfica real RSA-SHA256 sobre SignedInfo
  const signatureValue = crypto.sign('sha256', Buffer.from(signedInfo, 'utf8'), privateKey).toString('base64');

  // 4. Bloque <ext:UBLExtensions> según estándar SUNAT UBL 2.1
  const extensionsBlock = `  <ext:UBLExtensions>
    <ext:UBLExtension>
      <ext:ExtensionContent>
        <ds:Signature Id="SignatureSP">
          <ds:SignedInfo>
            <ds:CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>
            <ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>
            <ds:Reference URI="">
              <ds:Transforms>
                <ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/>
              </ds:Transforms>
              <ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>
              <ds:DigestValue>${digestValue}</ds:DigestValue>
            </ds:Reference>
          </ds:SignedInfo>
          <ds:SignatureValue>${signatureValue}</ds:SignatureValue>
          <ds:KeyInfo>
            <ds:X509Data>
              <ds:X509Certificate>${certBase64}</ds:X509Certificate>
            </ds:X509Data>
          </ds:KeyInfo>
        </ds:Signature>
      </ext:ExtensionContent>
    </ext:UBLExtension>
  </ext:UBLExtensions>`;

  // Inyectar <ext:UBLExtensions> inmediatamente después de la apertura de <Invoice ...>
  const signedXml = rawXml.replace(/(<Invoice\b[^>]*>)/, `$1\n${extensionsBlock}`);

  return {
    signedXml,
    digestValue,
    signatureMode
  };
}

module.exports = { signUblXml, getSigningCredentials };
