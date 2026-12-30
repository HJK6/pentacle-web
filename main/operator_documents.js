'use strict';

// Operator document sends (docs/workspace.md § Documents from the composer). The daemon is the
// authority for type, name, size and who may send; these are the bridge's own
// checks so a document never goes up as a plain upload and a refusal reads as
// one short line rather than a code: what the person can do, or that it is not possible.

const DOCUMENT_PURPOSE = 'chat_attachment';
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png']);
const NOT_ATTACHED = 'Can’t attach this file';
const OPERATOR_ONLY = NOT_ATTACHED;

const REFUSALS = Object.freeze({
  attachment_invalid: 'Attach this file again',
  attachment_missing: 'Attach this file again',
  operator_documents_disabled: NOT_ATTACHED,
  type_mismatch: NOT_ATTACHED,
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
