'use strict';

// Operator document sends (docs/workspace.md § Documents from the composer). The daemon is the
// authority for type, name, size and who may send; these are the bridge's own
// checks so a document never goes up as a plain upload and a refusal reads as
// a sentence rather than a code.

const DOCUMENT_PURPOSE = 'chat_attachment';
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png']);
const OPERATOR_ONLY = 'Only the operator can send files.';

const REFUSALS = Object.freeze({
  attachment_invalid: 'This file could not be sent. Attach it again.',
  attachment_missing: 'This file is no longer available. Attach it again.',
  operator_documents_disabled: 'Sending files is turned off on this server.',
  type_mismatch: 'This file’s contents do not match its type.',
  attachment_empty: 'Empty files cannot be attached.',
  unsupported_type: 'This file type cannot be attached.',
});

// A payload that names a purpose or a file name is a document upload. It must
// name both, exactly, so a half-formed request can never become a plain upload.
function documentUpload(payload) {
  if (!payload || typeof payload !== 'object'
    || (!Object.hasOwn(payload, 'purpose') && !Object.hasOwn(payload, 'filename'))) return null;
  const { purpose, filename } = payload;
  if (purpose !== DOCUMENT_PURPOSE || typeof filename !== 'string' || !filename.trim()) {
    throw new Error('File upload request is invalid.');
  }
  return { purpose, filename };
}

// A send carries a document when any attachment has an upload id or is not a
// JPEG or PNG image, the same split the daemon makes.
function sendCarriesDocument(attachments) {
  return Array.isArray(attachments) && attachments.some(item => item && typeof item === 'object'
    && (Object.hasOwn(item, 'upload_id') || !IMAGE_MIMES.has(item.mime)));
}

function withRefusalText(result) {
  const text = result?.ok === false ? REFUSALS[result.code] : undefined;
  return text ? { ...result, error: text } : result;
}

module.exports = { DOCUMENT_PURPOSE, OPERATOR_ONLY, REFUSALS, documentUpload, sendCarriesDocument, withRefusalText };
