'use strict';

const { NOT_SENT } = require('./draft_claim');

// Operator documents in the Web composer (docs/workspace.md § Documents from the composer).
// The daemon lists `operator_documents_v1` in the opening snapshot of a
// connection that accepts them. The composer offers documents only while the
// current connection's snapshot shows it, types a document by its extension,
// and uploads it as a managed upload with its purpose and name. A picked
// document waits with the draft's pictures in draft_records.js.

const IMAGE_ACCEPT = 'image/jpeg,image/png';
const DOCUMENT_PURPOSE = 'chat_attachment';
const DOCUMENT_TYPES = Object.freeze({
  pdf: 'application/pdf', zip: 'application/zip', '3mf': 'model/3mf', stl: 'model/stl',
  step: 'model/step', stp: 'model/step', scad: 'application/x-openscad',
  txt: 'text/plain', csv: 'text/csv', md: 'text/markdown',
});
const DOCUMENT_ACCEPT = Object.keys(DOCUMENT_TYPES).map(extension => `.${extension}`).join(',');
const UNSUPPORTED_TYPE = 'This file type cannot be attached.';
const UNAVAILABLE = 'Remove the file to send';
const NOT_ATTACHED = 'Can’t attach this file';
const FILE_ICON = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

// The ability belongs to one daemon connection. Any connection change forgets
// it, as does the host's `__capabilities` frame without it (sent at once on a
// restart whose disconnected frame is held back); only a connected snapshot
// that lists it brings it back.
function createOperatorDocumentsAbility() {
  let present = false;
  const listeners = new Set();
  function set(next) {
    if (next === present) return;
    present = next;
    for (const listener of [...listeners]) listener(present);
  }
  return {
    present: () => present,
    frame(frame) {
      if (!frame || typeof frame !== 'object') return;
      if (frame.type === 'snapshot') set(frame.connected === true && frame.capabilities?.operator_documents_v1 === true);
      else if (frame.type === '__reconnect' || Object.hasOwn(frame, 'connected')) set(false);
      else if (frame.type === '__capabilities' && frame.capabilities?.operator_documents_v1 !== true) set(false);
    },
    disconnected() { set(false); },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

// One per page, fed by the shell's chat-stream frames.
const operatorDocuments = createOperatorDocumentsAbility();

function acceptList(documents) {
  return documents ? `${IMAGE_ACCEPT},${DOCUMENT_ACCEPT}` : IMAGE_ACCEPT;
}

// The document type by extension only; the browser's reported type is ignored.
function documentType(file) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(String(file?.name || ''))?.[1]?.toLowerCase();
  return extension && Object.hasOwn(DOCUMENT_TYPES, extension) ? DOCUMENT_TYPES[extension] : null;
}

const isDocument = item => item?.kind === 'document';

function fileSizeLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (1024 * 102.4)) / 10} MB`;
}

function documentChip(document, item, remove) {
  const chip = document.createElement('div');
  chip.className = 'next-composer-attachment is-document';
  chip.dataset.attachmentId = item.id;
  chip.dataset.attachmentKind = 'document';
  chip.dataset.attachmentMime = item.mime;
  const icon = document.createElement('span');
  icon.className = 'next-composer-attachment-file';
  icon.innerHTML = FILE_ICON;
  const name = document.createElement('span');
  name.className = 'next-composer-attachment-name';
  name.textContent = item.name;
  name.title = item.name;
  const size = document.createElement('span');
  size.className = 'next-composer-attachment-size';
  size.textContent = fileSizeLabel(item.bytes);
  chip.append(icon, name, size, remove);
  return chip;
}

// A document goes up only as a managed upload. A reply without the managed
// upload id is a failure: nothing is ever sent by the plain upload.
async function uploadDocument(cc, item) {
  if (typeof cc?.chatUploadBlob !== 'function') throw new Error(NOT_ATTACHED);
  const result = await cc.chatUploadBlob({ dataBase64: item.dataBase64, sizeHintBytes: item.bytes,
    purpose: DOCUMENT_PURPOSE, filename: item.name }).catch(() => { throw new Error(NOT_SENT); });
  const key = String(result?.blob_sha || '').toLowerCase();
  if (!result?.ok || !/^[0-9a-f]{64}$/.test(key) || typeof result.upload_id !== 'string' || !result.upload_id) {
    throw new Error((result?.ok === false && result.error) || NOT_ATTACHED);
  }
  return { key, upload_id: result.upload_id, mime: String(result.media_type || item.mime),
    filename: String(result.filename || item.name), size: Number(result.bytes ?? result.size_bytes ?? item.bytes) };
}

module.exports = {
  IMAGE_ACCEPT, DOCUMENT_TYPES, UNSUPPORTED_TYPE, UNAVAILABLE,
  createOperatorDocumentsAbility, operatorDocuments, acceptList, documentType, isDocument, fileSizeLabel, documentChip, uploadDocument,
};
