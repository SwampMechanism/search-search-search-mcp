import { createHash } from 'node:crypto';
export function extractionProvenance(bytes, sourceFormat, parser, ocrPolicy = 'off', language, contentFormat) {
    return { source_sha256: createHash('sha256').update(bytes).digest('hex'),
        source_format: sourceFormat, parser, ocr_policy: ocrPolicy,
        ...(ocrPolicy !== 'off' && language ? { ocr_language: language.slice(0, 100) } : {}),
        ...(contentFormat ? { content_format: contentFormat } : {}) };
}
export function readExtractionProvenance(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    const row = value;
    if (typeof row.source_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.source_sha256)
        || !['pdf', 'image', 'docx', 'pptx', 'hwp', 'hwpx'].includes(String(row.source_format))
        || !['pdf-lib', 'liteparse', 'sharp', 'officeparser', 'xberg', 'kreuzberg', 'hwp-convert', 'archive'].includes(String(row.parser))
        || !['off', 'enabled', 'auto'].includes(String(row.ocr_policy)))
        return undefined;
    return { source_sha256: row.source_sha256, source_format: row.source_format,
        parser: row.parser, ocr_policy: row.ocr_policy,
        ...(row.ocr_policy !== 'off' && typeof row.ocr_language === 'string'
            ? { ocr_language: row.ocr_language.slice(0, 100) } : {}),
        ...(row.content_format === 'text' || row.content_format === 'markdown' ? { content_format: row.content_format } : {}) };
}
