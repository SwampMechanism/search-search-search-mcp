export function queryResponseDeadlineMs(value) {
    return value === undefined ? undefined : Math.min(Math.max(value, 1_000), 300_000);
}
export class ResearchQueryInterrupted extends Error {
    reason;
    request_id;
    phase;
    code;
    constructor(reason = 'caller_cancelled', request_id, phase) {
        super(reason === 'response_deadline'
            ? 'research query response deadline exceeded'
            : 'research search cancelled');
        this.reason = reason;
        this.request_id = request_id;
        this.phase = phase;
        this.name = 'ResearchQueryInterrupted';
        this.code = reason === 'response_deadline' ? 'QUERY_TIMEOUT' : 'QUERY_CANCELLED';
    }
}
export function waitForQuery(work, signal) {
    if (!signal)
        return work;
    return new Promise((resolve, reject) => {
        const aborted = () => {
            signal.removeEventListener('abort', aborted);
            reject(new ResearchQueryInterrupted());
        };
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted)
            aborted();
        // Observe the native work even after cancellation; it may not support abort.
        work.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
    });
}
