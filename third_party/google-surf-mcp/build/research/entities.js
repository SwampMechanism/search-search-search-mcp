import { createHash } from 'node:crypto';
export function normalizeEntityName(value) {
    const text = value.normalize('NFKC').trim().toLowerCase();
    const name = /^https?:\/\//.test(text)
        ? text.replace(/^https?:\/\/(?:www\.)?/, '').replace(/[?#].*$/, '')
        : text;
    return name
        .replace(/[^\p{L}\p{N}./:+_-]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
export function entityId(projectId, kind, normalizedName) {
    return createHash('sha256').update(`${projectId}\0${kind}\0${normalizedName}`)
        .digest('hex').slice(0, 24);
}
export function aliasId(projectId, entity, normalizedAlias) {
    return createHash('sha256').update(`${projectId}\0${entity}\0${normalizedAlias}`)
        .digest('hex').slice(0, 24);
}
function tokens(value) {
    return new Set(normalizeEntityName(value).split(/[\s/._:+-]+/).filter((token) => token.length > 1));
}
export function entitySimilarity(left, right) {
    const a = tokens(left);
    const b = tokens(right);
    if (!a.size || !b.size)
        return 0;
    let intersection = 0;
    for (const token of a)
        if (b.has(token))
            intersection++;
    return intersection / (a.size + b.size - intersection);
}
export function rankEntityCandidates(name, entities, aliasEntityIds, limit = 5) {
    const normalized = normalizeEntityName(name);
    return entities
        .filter((entity) => entity.status !== 'merged')
        .map((entity) => ({
        entity,
        match: entity.normalized_name === normalized
            ? 'exact'
            : aliasEntityIds.has(entity.entity_id)
                ? 'alias'
                : 'candidate',
        score: entity.normalized_name === normalized || aliasEntityIds.has(entity.entity_id)
            ? 1
            : entitySimilarity(name, entity.canonical_name),
    }))
        .filter((candidate) => candidate.score >= 0.35)
        .sort((a, b) => b.score - a.score
        || a.entity.canonical_name.localeCompare(b.entity.canonical_name))
        .slice(0, limit);
}
