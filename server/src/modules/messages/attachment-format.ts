import { errors } from '../../shared/errors/errors.js';

const officeParts = new Map([
  ['docx', 'word/document.xml'],
  ['xlsx', 'xl/workbook.xml'],
  ['pptx', 'ppt/presentation.xml'],
]);

function hasOfficeParts(data: Buffer, mainPart: string): boolean {
  // Inspect the ZIP directory only. Uploaded documents are never extracted.
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const end = data.lastIndexOf(endSignature, data.length - 22);
  if (end < 0 || data.length < 22 || end + 22 + data.readUInt16LE(end + 20) !== data.length) return false;
  const disk = data.readUInt16LE(end + 4);
  const directoryDisk = data.readUInt16LE(end + 6);
  const entries = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  let offset = data.readUInt32LE(end + 16);
  if (disk || directoryDisk || entries !== data.readUInt16LE(end + 8) || offset + size !== end) return false;
  let hasContentTypes = false;
  let hasMainPart = false;
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) return false;
    const nameLength = data.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
    if (next > end || (data.readUInt16LE(offset + 8) & 1) !== 0) return false;
    const name = data.toString('utf8', offset + 46, offset + 46 + nameLength);
    hasContentTypes ||= name === '[Content_Types].xml';
    hasMainPart ||= name === mainPart;
    offset = next;
  }
  return offset === end && hasContentTypes && hasMainPart;
}

export function attachmentContentType(name: string, data: Buffer): string {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'png' && data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if ((extension === 'jpg' || extension === 'jpeg') && data.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (extension === 'pdf' && data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  const mainPart = extension && officeParts.get(extension);
  if (mainPart && data.subarray(0, 4).toString('hex') === '504b0304' && hasOfficeParts(data, mainPart)) {
    return 'application/octet-stream';
  }
  throw errors.validation('Поддерживаются PNG, JPEG, PDF и офисные документы DOCX, XLSX, PPTX');
}
