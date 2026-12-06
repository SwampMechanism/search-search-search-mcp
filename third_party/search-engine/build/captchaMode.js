export function captchaModeFromConfig(cfg) {
    if (cfg.cloudMode)
        return 'cloud_fail_fast';
    if (cfg.remoteDebug)
        return 'remote_debug';
    if (!cfg.headless)
        return 'always_headed';
    return 'notify_spawn';
}
