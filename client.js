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
    const RAW_TOOLS = ['search', 'search_parallel', 'extract', 'scholar_search', 'health'];

    const LABELS = {
      search: { running: 'Searching', ok: 'Searched', error: 'Search failed', stopped: 'Search stopped' },
      search_parallel: { running: 'Searching', ok: 'Searched', error: 'Search failed', stopped: 'Search stopped' },
      extract: { running: 'Reading page', ok: 'Read page', error: 'Page read failed', stopped: 'Page read stopped' },
      scholar_search: { running: 'Searching papers', ok: 'Searched papers', error: 'Paper search failed', stopped: 'Paper search stopped' },
      health: { running: 'Checking server', ok: 'Server check', error: 'Server check failed', stopped: 'Server check stopped' },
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

    function querySummary(args) {
      if (args === null) return '';
      const queries = Array.isArray(args.queries)
        ? args.queries.filter(value => typeof value === 'string' && value !== '')
        : [];
      if (queries.length === 1) return queries[0];
      if (queries.length > 1) {
        const visible = queries.slice(0, 2).join(' · ');
        return queries.length > 2 ? `${visible} …` : visible;
      }
      return stringField(args, 'query');
    }

    function summaryFor(raw, args) {
      if (raw === 'health') return 'server health';
      if (raw === 'search_parallel') {
        const queries = args !== null && Array.isArray(args.queries)
          ? args.queries.filter(value => typeof value === 'string' && value !== '')
          : [];
        if (queries.length > 1) return `${queries.length} queries · ${querySummary(args)}`;
        return querySummary(args);
      }
      if (raw === 'extract') return stringField(args, 'url');
      return querySummary(args);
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

    function installStyles(ctx) {
      ctx.effect(() => {
        if (document.getElementById('sss-toolview-style') !== null) return () => {};
        const style = document.createElement('style');
        style.id = 'sss-toolview-style';
        style.textContent = CSS;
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
      },
    };
  },
});
