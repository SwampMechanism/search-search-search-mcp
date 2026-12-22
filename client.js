/**
 * Browser half of the Search Search Search MCP bundle.
 *
 * Registers a dedicated row for the five MCP tools. The collapsed row carries
 * the search glyph, the action, and the actual query or URL; expansion shows
 * the request and result. Styles use Harness theme tokens, and the module
 * imports nothing except the baseline React provided by the client loader.
 */

window.__ModuleLoader__.load({
  id: 'search-search-search-mcp',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const PREFIXES = ['mcp__search-search-search__', 'mcp_search-search-search_'];
    const RAW_TOOLS = ['search', 'search_parallel', 'search_background', 'extract', 'scholar_search', 'health'];

    const LABELS = {
      search: { running: 'Search using Google', ok: 'Search using Google', error: 'Search using Google', stopped: 'Search using Google' },
      search_parallel: { running: 'Search using Google', ok: 'Search using Google', error: 'Search using Google', stopped: 'Search using Google' },
      search_background: { running: 'Collect background search', ok: 'Collect background search', error: 'Collect background search', stopped: 'Collect background search' },
      extract: { running: 'Read page', ok: 'Read page', error: 'Read page', stopped: 'Read page' },
      scholar_search: { running: 'Search using Google Scholar', ok: 'Search using Google Scholar', error: 'Search using Google Scholar', stopped: 'Search using Google Scholar' },
      health: { running: 'Check MCP server', ok: 'Check MCP server', error: 'Check MCP server', stopped: 'Check MCP server' },
    };

    const CSS = `
.sss-card { display: flex; flex-direction: column; }
.sss-row {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  height: calc(24px + var(--dsh-content-font-delta, 0px));
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  transition: color 100ms ease;
}
@media (hover: hover) {
  .sss-row:hover { color: var(--dsw-alias-label-secondary); }
}
.sss-row[data-expandable] { cursor: pointer; }
.sss-leading {
  position: relative;
  flex: none;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 6px;
  color: inherit;
}
.sss-leading svg {
  width: calc(14px + var(--dsh-content-font-delta, 0px));
  height: calc(14px + var(--dsh-content-font-delta, 0px));
}
.sss-icon-idle {
  display: inline-flex;
  opacity: 1;
  transition: opacity 100ms ease;
}
.sss-chevron-hover {
  position: absolute;
  inset: 0;
  margin: auto;
  opacity: 0;
  transition: opacity 100ms ease;
}
@media (hover: hover) {
  .sss-row:hover .sss-icon-idle { opacity: 0; }
  .sss-row:hover .sss-chevron-hover { opacity: 1; }
}
.sss-title {
  flex: none;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
}
.sss-separator {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  margin: 0 8px;
  background: var(--dsw-alias-label-caption);
}
.sss-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
}
.sss-summary[data-error] { color: var(--dsw-alias-state-error-primary); }
.sss-summary[data-stopped] { color: var(--dsw-alias-state-warn-label); }
.sss-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 0 4px 4px;
}
.sss-block {
  overflow: hidden;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-markdown-code-block);
}
.sss-header {
  padding: 8px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-markdown-code-block-banner);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  color: var(--dsw-alias-label-caption);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.sss-pre {
  max-height: 220px;
  margin: 0;
  padding: 10px 12px 12px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: var(--dsw-font-markdown-code-block-small);
  color: var(--dsw-alias-label-secondary);
}
.sss-pre[data-error] { color: var(--dsw-alias-state-error-primary); }
.sss-waiting {
  padding: 2px 2px 2px 4px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-caption);
}
.sss-inspect {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  margin: 2px 0 2px 2px;
  padding: 2px 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
.sss-inspect:hover {
  background: var(--dsw-alias-interactive-bg-hover-solid);
  color: var(--dsw-alias-label-primary);
}
.sss-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .sss-row, .sss-icon-idle, .sss-chevron-hover { transition: none; }
}
`;

    // Native Settings page. Prefix every class and use only Harness public
    // theme tokens: this module never imports the client UI primitives bundle.
    const SETTINGS_CSS = `
.sss-st { display: flex; flex-direction: column; gap: 18px; padding-bottom: 20px; color: var(--dsw-alias-label-primary); }
.sss-st-header { display: flex; flex-direction: column; gap: 6px; }
.sss-st-title { margin: 0; font-size: 17px; font-weight: 600; line-height: 1.4; color: var(--dsw-alias-label-primary); }
.sss-st-subtitle { margin: 0; max-width: 680px; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-tertiary); }
.sss-st-live { min-height: 18px; margin: -8px 0 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.sss-st-live[data-kind='saved'] { color: var(--dsw-alias-state-success-primary, var(--dsw-alias-label-secondary)); }
.sss-st-live[data-kind='error'] { color: var(--dsw-alias-state-error-primary); }
.sss-st-group { display: flex; flex-direction: column; min-width: 0; }
.sss-st-group-title { margin: 0 0 2px; font-size: 11px; font-weight: 600; line-height: 1.5; letter-spacing: 0.055em; text-transform: uppercase; color: var(--dsw-alias-label-caption); }
.sss-st-field { display: flex; flex-direction: column; gap: 6px; padding: 12px 0; }
.sss-st-toggle { flex-direction: row; align-items: center; justify-content: space-between; gap: 24px; }
.sss-st-field + .sss-st-field { border-top: 0.5px solid var(--dsw-alias-border-l2); }
.sss-st-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  margin: 4px 0 6px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-state-business-primary);
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-layer-3);
}
.sss-st-hero-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.sss-st-label { font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-primary); }
.sss-st-hero .sss-st-label { font-size: 14px; font-weight: 600; }
.sss-st-help { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-tertiary); }
.sss-st-head { display: flex; align-items: center; gap: 8px; }
.sss-st-badges { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.sss-st-tag { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-4); font-size: 10px; font-weight: 500; line-height: 1; color: var(--dsw-alias-label-secondary); }
.sss-st-reset { border: none; background: none; padding: 0; font: inherit; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary); cursor: pointer; }
@media (hover: hover) { .sss-st-reset:hover:not(:disabled) { color: var(--dsw-alias-label-primary); } }
.sss-st-reset:disabled { cursor: default; opacity: 0.5; }
.sss-st-reset:focus-visible, .sss-st-summary:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; border-radius: var(--dsw-radius-sm, 6px); }
.sss-st-input {
  box-sizing: border-box;
  width: 100%;
  max-width: 520px;
  height: 34px;
  padding: 0 12px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-3);
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}
.sss-st-input::placeholder { color: var(--dsw-alias-label-caption); }
.sss-st-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.sss-st-input:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; opacity: 0.7; }
select.sss-st-input { padding-right: 30px; cursor: pointer; }
.sss-st-switch {
  box-sizing: border-box;
  position: relative;
  flex: 0 0 auto;
  width: 36px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  cursor: pointer;
}
.sss-st-switch[aria-checked='true'] { background: var(--dsw-alias-brand-primary); }
.sss-st-switch:disabled { cursor: default; opacity: 0.5; }
.sss-st-switch:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.sss-st-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-label-primary-foreground); transition: transform 120ms ease; }
.sss-st-switch[aria-checked='false'] .sss-st-thumb { background: var(--dsw-alias-switch-thumb); }
.sss-st-switch[aria-checked='true'] .sss-st-thumb { transform: translateX(16px); }
.sss-st-advanced { display: flex; flex-direction: column; gap: 12px; }
.sss-st-advanced > summary { list-style: none; display: flex; align-items: center; gap: 8px; padding: 9px 0; font-size: 13px; font-weight: 500; line-height: 1.5; color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; }
.sss-st-advanced > summary::-webkit-details-marker { display: none; }
.sss-st-chevron { display: inline-flex; transition: transform 120ms ease; color: var(--dsw-alias-label-tertiary); }
.sss-st-advanced[open] > summary .sss-st-chevron { transform: rotate(180deg); }
.sss-st-advanced-content { display: flex; flex-direction: column; gap: 18px; padding-top: 2px; }
.sss-st-loading { display: flex; align-items: center; gap: 8px; padding: 12px 0; font-size: 13px; color: var(--dsw-alias-label-tertiary); }
.sss-st-spinner { width: 14px; height: 14px; box-sizing: border-box; border: 1.5px solid var(--dsw-alias-border-l3); border-top-color: var(--dsw-alias-label-secondary); border-radius: 50%; animation: sss-st-spin 900ms linear infinite; }
@keyframes sss-st-spin { to { transform: rotate(360deg); } }
.sss-st-note { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
@media (prefers-reduced-motion: reduce) {
  .sss-st-thumb, .sss-st-chevron { transition: none; }
  .sss-st-spinner { animation-duration: 1800ms; }
}
`;

    function SearchIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: '14',
        height: '14',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('circle', {
          cx: '7', cy: '7', r: '4.5',
          fill: 'none', stroke: 'currentColor', strokeWidth: '1.5',
        }),
        h('path', {
          d: 'M10.5 10.5L14 14',
          fill: 'none', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round',
        }),
      );
    }

    function ChevronIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: '14',
        height: '14',
        'aria-hidden': 'true',
        focusable: 'false',
      },
        h('path', {
          d: 'M4 6.5l4 4 4-4',
          fill: 'none', stroke: 'currentColor', strokeWidth: '1.5',
          strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      );
    }

    function rawToolName(toolName) {
      for (const prefix of PREFIXES) {
        if (toolName.startsWith(prefix)) return toolName.slice(prefix.length);
      }
      return toolName;
    }

    function parseArgs(raw) {
      if (typeof raw !== 'string' || raw.trim() === '') return null;
      try {
        const value = JSON.parse(raw);
        return value !== null && typeof value === 'object' ? value : null;
      } catch {
        return null;
      }
    }

    function bounded(text, limit) {
      return text.length <= limit ? text : `${text.slice(0, limit)}\n…`;
    }

    function stringField(args, field) {
      if (args === null) return '';
      const value = args[field];
      return typeof value === 'string' ? value : '';
    }

    function summaryFor(raw, args) {
      if (raw === 'health') return 'server health';
      if (raw === 'search_parallel') {
        const queries = args !== null && Array.isArray(args.queries)
          ? args.queries.filter(value => typeof value === 'string' && value !== '')
          : [];
        if (queries.length === 1) return queries[0];
        if (queries.length > 1) {
          const visible = queries.slice(0, 2).join(' · ');
          return queries.length > 2 ? `${queries.length} queries · ${visible} …` : `${queries.length} queries · ${visible}`;
        }
      }
      if (raw === 'extract') return stringField(args, 'url');
      if (raw === 'search_background') {
        const ids = args !== null && Array.isArray(args.job_ids)
          ? args.job_ids.filter(value => typeof value === 'string' && value !== '')
          : [];
        return ids.length ? ids.join(' · ') : 'all background searches';
      }
      return stringField(args, 'query');
    }

    function titleFor(raw, state) {
      const labels = LABELS[raw] ?? { running: 'Working', ok: 'Done', error: 'Failed', stopped: 'Stopped' };
      if (state === 'running') return labels.running;
      if (state === 'error') return labels.error;
      if (state === 'stopped') return labels.stopped;
      return labels.ok;
    }

    function resultText(block) {
      if (!('kind' in block)) return null;
      const parts = [];
      if (Array.isArray(block.content)) {
        for (const item of block.content) {
          if (item !== null && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') {
            parts.push(item.text);
          } else {
            parts.push(JSON.stringify(item, null, 2));
          }
        }
      }
      if (parts.length === 0 && block.error !== undefined && block.error !== null) {
        parts.push(`${block.error.name}: ${block.error.code}`);
      }
      const text = parts.join('\n');
      return text === '' ? null : text;
    }

    function SearchToolRow(props) {
      const [open, setOpen] = React.useState(false);
      const block = props.block;
      const settled = 'kind' in block;
      const argsRaw = (settled ? block.call?.argsRaw : block.argsRaw) ?? '';
      const args = parseArgs(argsRaw);
      const raw = rawToolName(props.toolName);
      const state = !settled
        ? 'running'
        : block.error?.code === 'interrupted'
          ? 'stopped'
          : block.isError ? 'error' : 'ok';
      const title = titleFor(raw, state);
      const summary = summaryFor(raw, args);
      const result = resultText(block);
      const request = args === null
        ? (typeof argsRaw === 'string' && argsRaw !== '' ? argsRaw : '(no arguments)')
        : JSON.stringify(args, null, 2);
      const expandable = request !== '(no arguments)' || result !== null;
      const visible = open && expandable;
      const inspect = props.inspect;

      const toggle = () => {
        if (expandable) setOpen(value => !value);
      };
      const toggleFromKeyboard = (event) => {
        if (!expandable || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        toggle();
      };

      const leading = open
        ? h('span', { className: 'sss-leading' }, h(ChevronIcon))
        : h('span', { className: 'sss-leading' },
          h('span', { className: 'sss-icon-idle' }, h(SearchIcon)),
          expandable ? h('span', { className: 'sss-chevron-hover' }, h(ChevronIcon)) : null,
        );

      const disclosureProps = expandable ? {
        role: 'button',
        tabIndex: 0,
        'aria-expanded': open,
        'aria-label': `${title}: ${summary}`,
        onClick: toggle,
        onKeyDown: toggleFromKeyboard,
      } : {};

      return h('div', {
        className: 'sss-card',
        'data-tool': raw,
        'data-state': state,
      },
        h('div', {
          className: 'sss-row',
          'data-expandable': expandable || undefined,
          ...disclosureProps,
        },
          leading,
          state === 'running' ? h('span', { className: 'sss-visually-hidden' }, title) : null,
          h('span', { className: 'sss-title' }, title),
          summary !== '' ? h('span', { className: 'sss-separator', 'aria-hidden': 'true' }) : null,
          summary !== '' ? h('span', {
            className: 'sss-summary',
            'data-error': state === 'error' ? '' : undefined,
            'data-stopped': state === 'stopped' ? '' : undefined,
            title: summary,
          }, summary) : null,
        ),
        visible ? h('div', { className: 'sss-body' },
          h('section', { className: 'sss-block' },
            h('div', { className: 'sss-header' }, 'Request'),
            h('pre', { className: 'sss-pre' }, bounded(request, 6000)),
          ),
          h('section', { className: 'sss-block' },
            h('div', { className: 'sss-header' }, 'Result'),
            result !== null
              ? h('pre', {
                className: 'sss-pre',
                'data-error': state === 'error' ? '' : undefined,
              }, bounded(result, 12000))
              : h('div', { className: 'sss-waiting' }, settled ? '(no output)' : 'Waiting for result.'),
          ),
          inspect !== undefined ? h('button', {
            type: 'button',
            className: 'sss-inspect',
            onClick: (event) => {
              event.stopPropagation();
              inspect();
            },
          }, 'Inspect') : null,
        ) : null,
      );
    }

    // ---------------------------------------------------------------------
    // Native Harness Settings section
    // ---------------------------------------------------------------------

    const SETTINGS_NS = 'search-search-search-mcp.settings';
    const SETTINGS_ENTRY = 'search-search-search-mcp';
    const SECTION_ID = 'search-search-search-mcp';

    // Fallback mirrors the volatile defaults in index.js. It is only used if
    // a ready snapshot omits a newly added field during a rolling update.
    const SETTINGS_FALLBACK = {
      profileRoot: '', locale: 'en-US', browserHeadless: false, chromePath: '',
      allowPrivate: true, idleCloseMs: 300000, navTimeoutMs: 24000,
      cacheTtlSearchMs: 900000, captchaAuto: false, captchaClassifier: true,
      captchaMinConfidence: 0.5, captchaVisionUrl: '', captchaVisionModel: '',
      captchaVisionKey: 'local', captchaVisionTimeoutMs: 12000,
      captchaHeadless: false, captchaTimeoutMs: 80000, captchaHumanMs: 120000,
      humanlikeMode: 'off', usePool: false, llmHeal: false,
      rateLimitPerMin: 10, rateLimitWaitMs: 90000, resolveConcurrency: 3,
      resolveGateMs: 300, resolveBudgetMs: 90000, verifyWaitMs: 45000,
      siteChallengeMs: 30000, command: 'node', startupTimeoutMs: 30000,
      toolCallTimeoutMs: 320000, toolLoading: 'on-demand', backgroundDelivery: true,
    };

    const SETTINGS_COPY = {
      en: {
        nav: 'Search Search Search',
        title: 'Search Search Search MCP',
        subtitle: 'Google search in a real browser. Changes are saved to this profile immediately and passed to the MCP server.',
        loading: 'Loading settings…',
        unavailable: 'Settings are not available in this Harness version.',
        readonly: 'This profile is read-only. Settings are shown without editing controls.',
        saving: 'Saving',
        saved: 'Saved',
        saveFailed: 'Could not save',
        invalidNumber: 'Enter a valid number within the allowed range.',
        invalidText: 'This field cannot be empty.',
        changed: 'Changed',
        reset: 'Reset',
        advanced: 'Advanced settings: limits, timeouts and MCP server',
        groupCaptcha: 'CAPTCHA',
        groupSearch: 'Search and browser',
        groupLimits: 'Limits and timeouts',
        groupPlugin: 'MCP server',

        captchaAuto: 'Automatically recognize and solve CAPTCHA',
        captchaAutoHelp: 'On: the built-in solver answers checkbox and image-grid challenges. Off: the browser stops at the challenge and waits for you to confirm it.',
        captchaClassifier: 'Use the built-in image classifier',
        captchaClassifierHelp: 'The bundled offline ONNX classifier recognizes grid images without sending them to a model provider.',
        captchaMinConfidence: 'Minimum classifier confidence',
        captchaMinConfidenceHelp: 'Between 0 and 1. Lower values accept more answers; higher values are stricter.',
        captchaVisionUrl: 'Vision endpoint URL',
        captchaVisionUrlHelp: 'Optional OpenAI-compatible chat-completions endpoint for image grids the local classifier cannot name. Leave blank to stay fully offline.',
        captchaVisionModel: 'Vision model',
        captchaVisionModelHelp: 'Name of an image-capable model served by the vision endpoint.',
        captchaVisionKey: 'Vision endpoint key',
        captchaVisionKeyHelp: 'Key sent as a Bearer token to your vision endpoint. The local default is “local”.',
        captchaVisionTimeoutMs: 'Vision request timeout (ms)',
        captchaVisionTimeoutMsHelp: 'How long one image-grid request may wait for the optional vision model.',
        captchaHeadless: 'Headless manual fallback',
        captchaHeadlessHelp: 'On: when automatic solving needs a person, keep no visible browser window. Off: open the headed browser for manual confirmation.',
        captchaTimeoutMs: 'CAPTCHA timeout (ms)',
        captchaTimeoutMsHelp: 'Overall time allowed for recovering from a CAPTCHA before the call reports a block.',
        captchaHumanMs: 'Manual confirmation window (ms)',
        captchaHumanMsHelp: 'How long the browser stays open for a person to finish a challenge. Set the overall CAPTCHA timeout to 0 to fail fast.',

        browserHeadless: 'Headless browser',
        browserHeadlessHelp: 'On: Chromium runs without a visible window. Off: keep it visible; some marketplace pages need a headed browser to pass their JavaScript checks.',
        locale: 'Search results language',
        localeHelp: 'Language sent to Google as the SERP locale. English (en-US) is the most tested because page markers and challenge phrases are English-tuned.',
        allowPrivate: 'Allow private network addresses',
        allowPrivateHelp: 'Needed when a fake-IP DNS or proxy maps public hosts into private ranges, or when reading intranet pages. Off keeps the stricter extraction guard.',
        humanlikeMode: 'Query typing mode',
        humanlikeModeHelp: 'Fast (off) types immediately. Inline and background imitate a human cadence, which is about 140 ms per character (slower).',
        humanlikeOff: 'Fast (off)',
        humanlikeInline: 'Humanlike, inline',
        humanlikeBackground: 'Humanlike, background',
        idleCloseMs: 'Keep the browser warm (ms)',
        idleCloseMsHelp: 'Idle time before closing the browser between calls. A warm profile is challenged less often; 0 closes it immediately.',
        usePool: 'Use the browser profile pool',
        usePoolHelp: 'Parallel cloned browser profiles. Off is recommended for signed Google redirect links: the pool cannot resolve all of them.',

        llmHeal: 'LLM-assisted self-healing',
        llmHealHelp: 'Optional workflow repair through a separate LLM provider. It needs its own API-key environment variables; leave off for normal searching.',
        navTimeoutMs: 'Navigation timeout (ms)',
        navTimeoutMsHelp: 'Maximum wait for a page or search-results navigation to finish.',
        cacheTtlSearchMs: 'Search cache lifetime (ms)',
        cacheTtlSearchMsHelp: 'How long search results stay cached. Degraded result sets use a shorter lifetime in the engine.',
        rateLimitPerMin: 'Requests per minute',
        rateLimitPerMinHelp: 'The plugin’s own politeness limiter. Calls above the budget wait instead of failing.',
        rateLimitWaitMs: 'Rate-limit wait (ms)',
        rateLimitWaitMsHelp: 'Maximum time a call may wait for the rate limiter; 0 rejects immediately when over budget.',
        resolveConcurrency: 'Parallel link resolvers',
        resolveConcurrencyHelp: 'Number of redirect links resolved simultaneously after a search.',
        resolveGateMs: 'Gap between redirect requests (ms)',
        resolveGateMsHelp: 'Spacing between consecutive hits on Google redirect links.',
        resolveBudgetMs: 'Link resolution budget (ms)',
        resolveBudgetMsHelp: 'Wall-clock time one search may spend resolving result links. Only links still unresolved at the deadline are deferred.',
        verifyWaitMs: 'Verification countdown wait (ms)',
        verifyWaitMsHelp: 'Per-page cap for waiting out Google’s “Continue” countdown on a result redirect.',
        siteChallengeMs: 'Marketplace challenge wait (ms)',
        siteChallengeMsHelp: 'How long extraction waits for a marketplace JavaScript challenge or retry page before reading it.',

        chromePath: 'Browser executable path',
        chromePathHelp: 'Optional Chrome or Chromium executable. Leave blank to use the detected browser or Playwright’s bundled Chromium.',
        profileRoot: 'Browser profile directory',
        profileRootHelp: 'Where the reusable browser profile, cookies, cache and solver artifacts live.',
        command: 'Node executable for the MCP server',
        commandHelp: 'Command used to spawn the bundled server. “node” works when Node is on PATH; use a full path if it is not.',
        startupTimeoutMs: 'Server startup timeout (ms)',
        startupTimeoutMsHelp: 'How long Harness waits for the MCP server to start.',
        toolCallTimeoutMs: 'Tool call timeout (ms)',
        toolCallTimeoutMsHelp: 'Host budget for one search, extraction or research call, including CAPTCHA recovery.',
        toolLoading: 'Tool definitions in the model prompt',
        toolLoadingHelp: 'On demand exposes a short catalog first and loads full schemas when the agent needs them, saving context. Eager sends every schema up front. Applies to DeepSeek Harness; plain MCP clients stay eager.',
        toolLoadingEager: 'All tools up front',
        toolLoadingOnDemand: 'On demand',
        backgroundDelivery: 'Deliver finished searches automatically',
        backgroundDeliveryHelp: 'On: an early partial Google answer finishes in the background and wakes this same agent with the remaining URLs and extracted text. Off: progressive jobs still run, but collect them manually with search_background.',
      },
      ru: {
        nav: 'Search Search Search',
        title: 'Search Search Search MCP',
        subtitle: 'Поиск Google в реальном браузере. Изменения сразу сохраняются в этом профиле и передаются MCP-серверу.',
        loading: 'Загрузка настроек…',
        unavailable: 'Настройки недоступны в этой версии Harness.',
        readonly: 'Профиль доступен только для чтения. Значения показаны без возможности редактирования.',
        saving: 'Сохранение',
        saved: 'Сохранено',
        saveFailed: 'Не удалось сохранить',
        invalidNumber: 'Введите число в допустимом диапазоне.',
        invalidText: 'Это поле не может быть пустым.',
        changed: 'Изменено',
        reset: 'Сбросить',
        advanced: 'Дополнительно: лимиты, таймауты и MCP-сервер',
        groupCaptcha: 'Капча',
        groupSearch: 'Поиск и браузер',
        groupLimits: 'Лимиты и таймауты',
        groupPlugin: 'MCP-сервер',

        captchaAuto: 'Автоматически распознавать и решать капчу',
        captchaAutoHelp: 'Включено: встроенный решатель отвечает на галочку и сетки с картинками. Выключено: браузер останавливается на проверке и ждёт вашего подтверждения.',
        captchaClassifier: 'Использовать встроенный классификатор картинок',
        captchaClassifierHelp: 'Локальный ONNX-классификатор из комплекта распознаёт картинки сетки без отправки запросов провайдеру.',
        captchaMinConfidence: 'Минимальная уверенность классификатора',
        captchaMinConfidenceHelp: 'От 0 до 1. Меньшее значение принимает больше ответов, большее — строже отсекает неуверенные.',
        captchaVisionUrl: 'URL vision-эндпоинта',
        captchaVisionUrlHelp: 'Необязательный OpenAI-совместимый эндпоинт chat/completions для картинок, которые не назвал локальный классификатор. Пусто — полностью офлайн.',
        captchaVisionModel: 'Vision-модель',
        captchaVisionModelHelp: 'Название модели, которая умеет распознавать изображения на вашем эндпоинте.',
        captchaVisionKey: 'Ключ vision-эндпоинта',
        captchaVisionKeyHelp: 'Ключ передаётся как Bearer-токен вашему эндпоинту. Для локального сервера по умолчанию используется «local».',
        captchaVisionTimeoutMs: 'Таймаут vision-запроса (мс)',
        captchaVisionTimeoutMsHelp: 'Сколько один запрос с сеткой картинок может ждать необязательную vision-модель.',
        captchaHeadless: 'Ручное подтверждение без окна',
        captchaHeadlessHelp: 'Включено: если автоматом решить не вышло, видимое окно не открывается. Выключено: открывается обычное окно браузера для ручного прохождения капчи.',
        captchaTimeoutMs: 'Таймаут ожидания капчи (мс)',
        captchaTimeoutMsHelp: 'Общее время на выход из капчи, после которого вызов сообщает о блокировке.',
        captchaHumanMs: 'Время на ручное подтверждение (мс)',
        captchaHumanMsHelp: 'Сколько браузер ждёт человека для прохождения проверки. Чтобы завершать сразу без ожидания, задайте общий таймаут капчи 0.',

        browserHeadless: 'Браузер без окна (headless)',
        browserHeadlessHelp: 'Включено: Chromium работает без видимого окна. Выключено: окно остаётся видимым — некоторым магазинам нужен обычный браузер для прохождения JS-проверки.',
        locale: 'Язык результатов поиска',
        localeHelp: 'Локаль страницы выдачи Google. Английский en-US проверен лучше всего: разметка и фразы проверок рассчитаны на английский.',
        allowPrivate: 'Разрешать приватные сетевые адреса',
        allowPrivateHelp: 'Нужно, когда fake-IP DNS или прокси отдаёт публичным сайтам адреса из приватных диапазонов, а также для чтения локальных страниц. Выключено — строгая проверка адресов.',
        humanlikeMode: 'Режим набора запроса',
        humanlikeModeHelp: 'Быстрый off печатает сразу. Inline и background имитируют человеческий темп — около 140 мс на символ, это медленнее.',
        humanlikeOff: 'Быстрый (off)',
        humanlikeInline: 'Как человек, в процессе',
        humanlikeBackground: 'Как человек, в фоне',
        idleCloseMs: 'Держать браузер тёплым (мс)',
        idleCloseMsHelp: 'Сколько держать браузер открытым между вызовами. Тёплый профиль реже получает капчу; 0 закрывает браузер сразу.',
        usePool: 'Использовать пул профилей браузера',
        usePoolHelp: 'Параллельные клонированные профили. Для подписанных редиректов Google рекомендуется выключить: пул разрешает их не все.',

        llmHeal: 'LLM-самовосстановление',
        llmHealHelp: 'Необязательное восстановление сценариев через отдельного LLM-провайдера. Нужны собственные переменные окружения с ключами API; для обычного поиска оставьте выключенным.',
        navTimeoutMs: 'Таймаут навигации (мс)',
        navTimeoutMsHelp: 'Максимальное ожидание загрузки страницы или перехода к результатам поиска.',
        cacheTtlSearchMs: 'Время жизни кэша поиска (мс)',
        cacheTtlSearchMsHelp: 'Как долго хранятся результаты поиска. Для неполной выдачи движок использует меньший срок.',
        rateLimitPerMin: 'Запросов в минуту',
        rateLimitPerMinHelp: 'Собственный ограничитель темпа плагина. Вызовы сверх бюджета ждут в очереди, а не падают с ошибкой.',
        rateLimitWaitMs: 'Ожидание при лимите запросов (мс)',
        rateLimitWaitMsHelp: 'Максимум ожидания очереди ограничителя. 0 — сразу отклонять вызовы сверх лимита.',
        resolveConcurrency: 'Параллельных обработчиков ссылок',
        resolveConcurrencyHelp: 'Сколько редирект-ссылок одновременно разрешается после поиска.',
        resolveGateMs: 'Интервал между запросами редиректов (мс)',
        resolveGateMsHelp: 'Пауза между последовательными переходами по ссылкам редиректа Google.',
        resolveBudgetMs: 'Бюджет разрешения ссылок (мс)',
        resolveBudgetMsHelp: 'Время, которое один поиск может потратить на разрешение ссылок. Откладываются только ссылки, ещё не разрешённые к дедлайну.',
        verifyWaitMs: 'Ожидание отсчёта проверки (мс)',
        verifyWaitMsHelp: 'Лимит на одну страницу при ожидании кнопки «Продолжить» на редиректе Google.',
        siteChallengeMs: 'Ожидание JS-проверки магазинов (мс)',
        siteChallengeMsHelp: 'Сколько извлечение ждёт JavaScript-проверку или страницу повтора маркетплейса, прежде чем читать контент.',

        chromePath: 'Путь к исполняемому файлу браузера',
        chromePathHelp: 'Необязательный путь к Chrome или Chromium. Пусто — используется найденный браузер или Chromium из комплекта Playwright.',
        profileRoot: 'Каталог профиля браузера',
        profileRootHelp: 'Где хранятся переиспользуемый профиль, cookie, кэш и артефакты решателя капчи.',
        command: 'Исполняемый файл Node для MCP-сервера',
        commandHelp: 'Команда запуска встроенного сервера. «node» подходит, если Node есть в PATH; иначе укажите полный путь.',
        startupTimeoutMs: 'Таймаут запуска сервера (мс)',
        startupTimeoutMsHelp: 'Сколько Harness ждёт запуска MCP-сервера.',
        toolCallTimeoutMs: 'Таймаут вызова инструмента (мс)',
        toolCallTimeoutMsHelp: 'Бюджет Harness на один поиск, извлечение или исследование, включая выход из капчи.',
        toolLoading: 'Определения инструментов в промпте модели',
        toolLoadingHelp: 'По требованию: сначала только короткий каталог, полные схемы загружаются, когда агенту нужен инструмент — экономия контекста. Все сразу: отправлять каждую схему заранее. Работает в DeepSeek Harness; обычные MCP-клиенты всегда получают инструменты сразу.',
        toolLoadingEager: 'Все сразу',
        toolLoadingOnDemand: 'По требованию',
        backgroundDelivery: 'Автоматически доставлять завершённые поиски',
        backgroundDeliveryHelp: 'Включено: ранний частичный ответ Google дополняется в фоне, а этот же агент получает оставшиеся ссылки и извлечённый текст. Выключено: фоновые задачи работают, но их собирают вручную через search_background.',
      },
    };

    const SETTINGS_GROUPS = [
      {
        id: 'captcha', title: 'groupCaptcha', detailed: false, fields: [
          { field: 'captchaAuto', kind: 'toggle', hero: true },
          { field: 'captchaClassifier', kind: 'toggle' },
          { field: 'captchaMinConfidence', kind: 'number', min: 0, max: 1, step: 0.05 },
          { field: 'captchaVisionUrl', kind: 'text', placeholder: 'http://127.0.0.1:8080/v1/chat/completions' },
          { field: 'captchaVisionModel', kind: 'text' },
          { field: 'captchaVisionKey', kind: 'password' },
          { field: 'captchaVisionTimeoutMs', kind: 'number', min: 100, max: 600000, step: 100, integer: true },
          { field: 'captchaHeadless', kind: 'toggle' },
          { field: 'captchaTimeoutMs', kind: 'number', min: 0, max: 1800000, step: 1000, integer: true },
          { field: 'captchaHumanMs', kind: 'number', min: 0, max: 1800000, step: 1000, integer: true },
        ],
      },
      {
        id: 'search', title: 'groupSearch', detailed: false, fields: [
          { field: 'browserHeadless', kind: 'toggle' },
          { field: 'locale', kind: 'select', options: ['en-US', 'ru-RU', 'de-DE', 'es-ES', 'fr-FR', 'pt-BR'] },
          { field: 'allowPrivate', kind: 'toggle' },
          { field: 'humanlikeMode', kind: 'select', options: ['off', 'inline', 'background'], optionPrefix: 'humanlike' },
          { field: 'idleCloseMs', kind: 'number', min: 0, max: 86400000, step: 1000, integer: true },
          { field: 'usePool', kind: 'toggle' },
          { field: 'backgroundDelivery', kind: 'toggle' },
        ],
      },
      {
        id: 'limits', title: 'groupLimits', detailed: true, fields: [
          { field: 'llmHeal', kind: 'toggle' },
          { field: 'navTimeoutMs', kind: 'number', min: 1000, max: 600000, step: 1000, integer: true },
          { field: 'cacheTtlSearchMs', kind: 'number', min: 0, max: 604800000, step: 60000, integer: true },
          { field: 'rateLimitPerMin', kind: 'number', min: 1, max: 600, step: 1, integer: true },
          { field: 'rateLimitWaitMs', kind: 'number', min: 0, max: 300000, step: 1000, integer: true },
          { field: 'resolveConcurrency', kind: 'number', min: 1, max: 32, step: 1, integer: true },
          { field: 'resolveGateMs', kind: 'number', min: 0, max: 60000, step: 50, integer: true },
          { field: 'resolveBudgetMs', kind: 'number', min: 0, max: 1800000, step: 1000, integer: true },
          { field: 'verifyWaitMs', kind: 'number', min: 0, max: 600000, step: 1000, integer: true },
          { field: 'siteChallengeMs', kind: 'number', min: 0, max: 600000, step: 1000, integer: true },
        ],
      },
      {
        id: 'plugin', title: 'groupPlugin', detailed: true, fields: [
          { field: 'chromePath', kind: 'text' },
          { field: 'profileRoot', kind: 'text', required: true },
          { field: 'command', kind: 'text', required: true },
          { field: 'startupTimeoutMs', kind: 'number', min: 1000, max: 600000, step: 1000, integer: true },
          { field: 'toolCallTimeoutMs', kind: 'number', min: 5000, max: 3600000, step: 5000, integer: true },
          { field: 'toolLoading', kind: 'select', options: ['eager', 'on-demand'], optionPrefix: 'toolLoading' },
        ],
      },
    ];

    function SettingsPanel(props) {
      const form = props.form;
      const t = props.t;
      const [snapshot, setSnapshot] = React.useState(() => form.getSnapshot());
      const [drafts, setDrafts] = React.useState(() => ({}));
      const [activity, setActivity] = React.useState(() => ({ kind: 'idle' }));

      React.useEffect(() => {
        setSnapshot(form.getSnapshot());
        return form.subscribe(() => setSnapshot(form.getSnapshot()));
      }, [form]);

      const snap = snapshot ?? form.getSnapshot();
      const busy = activity.kind === 'saving';
      const disabled = !snap.writable || busy;
      const current = snap.value !== null && typeof snap.value === 'object' ? snap.value : {};
      const user = snap.user !== null && typeof snap.user === 'object' ? snap.user : {};
      const valueOf = (field) => current[field] === undefined ? SETTINGS_FALLBACK[field] : current[field];
      const isOverridden = (field) => Object.prototype.hasOwnProperty.call(user, field);
      const clearDraft = (field) => setDrafts(previous => {
        if (!Object.prototype.hasOwnProperty.call(previous, field)) return previous;
        const next = { ...previous };
        delete next[field];
        return next;
      });
      const stageDraft = (field, value) => setDrafts(previous => ({ ...previous, [field]: value }));

      const writeField = async (field, value, label) => {
        setActivity({ kind: 'saving', field, label });
        try {
          const accepted = await form.set(field, value);
          if (accepted) {
            clearDraft(field);
            setActivity({ kind: 'saved', field, label });
          } else {
            setActivity({ kind: 'error', field, label, message: t('saveFailed') });
          }
        } catch (error) {
          setActivity({ kind: 'error', field, label, message: String(error?.message ?? error) });
        }
      };

      const resetField = async (field, label) => {
        clearDraft(field);
        setActivity({ kind: 'saving', field, label });
        try {
          const accepted = await form.unset(field);
          if (accepted) setActivity({ kind: 'saved', field, label });
          else setActivity({ kind: 'error', field, label, message: t('saveFailed') });
        } catch (error) {
          setActivity({ kind: 'error', field, label, message: String(error?.message ?? error) });
        }
      };

      const commitDraft = (meta) => {
        if (!snap.writable || busy) return;
        if (!Object.prototype.hasOwnProperty.call(drafts, meta.field)) return;
        const label = t(meta.field);
        const raw = drafts[meta.field];
        const before = valueOf(meta.field);
        if (meta.kind === 'number') {
          const normalized = raw.trim().replace(',', '.');
          const value = normalized === '' ? Number.NaN : Number(normalized);
          const valid = Number.isFinite(value)
            && value >= meta.min && value <= meta.max
            && (!meta.integer || Number.isInteger(value));
          if (!valid) {
            setActivity({ kind: 'error', field: meta.field, label, message: t('invalidNumber') });
            return;
          }
          if (value === before) clearDraft(meta.field);
          else void writeField(meta.field, value, label);
          return;
        }
        const text = raw.trim();
        if (meta.required && text === '') {
          setActivity({ kind: 'error', field: meta.field, label, message: t('invalidText') });
          return;
        }
        if (text === String(before ?? '')) clearDraft(meta.field);
        else void writeField(meta.field, text, label);
      };

      const statusText = activity.kind === 'saving'
        ? `${t('saving')}: ${activity.label}…`
        : activity.kind === 'saved'
          ? `${t('saved')}: ${activity.label}`
          : activity.kind === 'error'
            ? `${t('saveFailed')}: ${activity.label}. ${activity.message}`
            : '';

      const renderBadges = (meta, label) => {
        if (!isOverridden(meta.field) && !(Object.prototype.hasOwnProperty.call(drafts, meta.field))) return null;
        return h('span', { className: 'sss-st-badges' },
          isOverridden(meta.field) ? h('span', { className: 'sss-st-tag' }, t('changed')) : null,
          isOverridden(meta.field) ? h('button', {
            type: 'button',
            className: 'sss-st-reset',
            disabled,
            'aria-label': `${t('reset')}: ${label}`,
            onClick: () => { void resetField(meta.field, label); },
          }, t('reset')) : null,
        );
      };

      const renderField = (meta) => {
        const label = t(meta.field);
        const help = t(`${meta.field}Help`);
        const id = `sss-st-${meta.field}`;
        const describedBy = `${id}-help`;
        const invalid = activity.kind === 'error' && activity.field === meta.field;
        const badges = renderBadges(meta, label);

        if (meta.kind === 'toggle') {
          const checked = Boolean(valueOf(meta.field));
          return h('div', { key: meta.field, className: meta.hero ? 'sss-st-hero' : 'sss-st-field sss-st-toggle', 'data-field': meta.field },
            h('div', { className: 'sss-st-hero-copy' },
              h('div', { className: 'sss-st-head' }, h('span', { className: 'sss-st-label' }, label), badges),
              h('p', { className: 'sss-st-help', id: describedBy }, help),
            ),
            h('button', {
              type: 'button',
              role: 'switch',
              className: 'sss-st-switch',
              'data-field': meta.field,
              'aria-checked': checked,
              'aria-label': label,
              'aria-describedby': describedBy,
              disabled,
              onClick: () => { void writeField(meta.field, !checked, label); },
            }, h('span', { className: 'sss-st-thumb' })),
          );
        }

        if (meta.kind === 'select') {
          return h('div', { key: meta.field, className: 'sss-st-field', 'data-field': meta.field },
            h('div', { className: 'sss-st-head' }, h('label', { className: 'sss-st-label', htmlFor: id }, label), badges),
            h('select', {
              id, className: 'sss-st-input', 'data-field': meta.field, value: String(valueOf(meta.field)), disabled,
              'aria-describedby': describedBy,
              onChange: (event) => { void writeField(meta.field, event.target.value, label); },
            }, meta.options.map(option => h('option', { key: option, value: option },
        meta.optionPrefix ? t(`${meta.optionPrefix}${option.charAt(0).toUpperCase()}${option.slice(1).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())}`) : option))),
            h('p', { className: 'sss-st-help', id: describedBy }, help),
          );
        }

        const staged = Object.prototype.hasOwnProperty.call(drafts, meta.field);
        const text = staged ? drafts[meta.field] : String(valueOf(meta.field) ?? '');
        return h('div', { key: meta.field, className: 'sss-st-field', 'data-field': meta.field },
          h('div', { className: 'sss-st-head' }, h('label', { className: 'sss-st-label', htmlFor: id }, label), badges),
          h('input', {
            id,
            className: 'sss-st-input',
            type: meta.kind === 'password' ? 'password' : 'text',
            inputMode: meta.kind === 'number' ? 'decimal' : undefined,
            autoComplete: meta.kind === 'password' ? 'off' : undefined,
            spellCheck: meta.kind === 'text' ? false : undefined,
            'aria-describedby': describedBy,
            'aria-invalid': invalid ? true : undefined,
            'data-field': meta.field,
            placeholder: meta.placeholder ?? '',
            value: text,
            disabled,
            onChange: (event) => stageDraft(meta.field, event.target.value),
            onBlur: () => commitDraft(meta),
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                clearDraft(meta.field);
                event.currentTarget.blur();
              }
            },
          }),
          h('p', { className: 'sss-st-help', id: describedBy }, help),
        );
      };

      const renderGroup = (group) => h('section', { key: group.id, className: 'sss-st-group', 'data-group': group.id },
        h('h3', { className: 'sss-st-group-title' }, t(group.title)),
        group.fields.map(renderField),
      );

      const header = h('header', { className: 'sss-st-header' },
        h('h2', { className: 'sss-st-title' }, t('title')),
        h('p', { className: 'sss-st-subtitle' }, t('subtitle')),
      );

      if (snap.status === 'loading') {
        return h('div', { className: 'sss-st', 'data-settings': SETTINGS_ENTRY, 'data-status': 'loading' },
          header,
          h('div', { className: 'sss-st-loading', role: 'status' }, h('span', { className: 'sss-st-spinner', 'aria-hidden': 'true' }), t('loading')),
        );
      }

      const standard = SETTINGS_GROUPS.filter(group => !group.detailed);
      const detailed = SETTINGS_GROUPS.filter(group => group.detailed);
      return h('div', { className: 'sss-st', 'data-settings': SETTINGS_ENTRY, 'data-status': snap.status },
        header,
        snap.status === 'unavailable'
          ? h('p', { className: 'sss-st-note' }, t('unavailable'))
          : h(React.Fragment, null,
            !snap.writable ? h('p', { className: 'sss-st-note' }, t('readonly')) : null,
            h('p', { className: 'sss-st-live', role: 'status', 'aria-live': 'polite', 'data-kind': activity.kind }, statusText),
            standard.map(renderGroup),
            h('details', { className: 'sss-st-advanced' },
              h('summary', { className: 'sss-st-summary' },
                h('span', { className: 'sss-st-chevron', 'aria-hidden': 'true' }, h(ChevronIcon)),
                t('advanced'),
              ),
              h('div', { className: 'sss-st-advanced-content' }, detailed.map(renderGroup)),
            ),
          ),
      );
    }

    function installStyles(ctx) {
      ctx.effect(() => {
        if (document.getElementById('sss-toolview-style') !== null) return () => {};
        const style = document.createElement('style');
        style.id = 'sss-toolview-style';
        style.textContent = CSS + SETTINGS_CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'search-search-search-mcp: toolview styles');
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        installStyles(ctx);
        for (const raw of RAW_TOOLS) {
          for (const prefix of PREFIXES) {
            const key = `${prefix}${raw}`;
            ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key,
            }, SearchToolRow));
          }
        }

        // The settings page is optional: an older Harness without
        // configForms still gets the tool rows above. whileServed registers
        // the section only while the Host exposes our volatile Config schema.
        if (typeof ctx.inject === 'function') {
          ctx.inject(['configForms', 'locale'], (child) => {
            const t = child.locale.bind(SETTINGS_NS);
            child.effect(() => child.locale.register(SETTINGS_NS, SETTINGS_COPY), 'search-search-search-mcp: settings dictionaries');
            const form = child.configForms.get(SETTINGS_ENTRY);
            child.effect(() => child.configForms.whileServed([SETTINGS_ENTRY], () => {
              const offSection = child.slots.inject('settings.section', () => child.slots.register({
                name: 'settings.section',
                id: SECTION_ID,
                order: 45,
                label: () => t('nav'),
                locale: SETTINGS_NS,
              }, props => h(SettingsPanel, { ...props, form, t })));
              const offIcon = child.slots.inject('settings.section.icon', () => child.slots.register({
                name: 'settings.section.icon',
                id: SECTION_ID,
                locale: SETTINGS_NS,
              }, SearchIcon));
              return () => {
                offSection?.();
                offIcon?.();
              };
            }), 'search-search-search-mcp: native settings section');
          });
        }
      },
    };
  },
});
