// Link Discovery unit test: no network, deterministic.
//   node tests/test-link-discovery.mjs
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'

let pass = 0, fail = 0;
const buildDir = process.env.SURF_BUILD_DIR
    ?? fileURLToPath(new URL('../third_party/google-surf-mcp/build/', import.meta.url));
const load = async (name) => import(pathToFileURL(join(buildDir, name)).href);
const { linksFromHtml, linksFromText, canonicalUrl } = await load('linkDiscovery.js');
function check(name, condition, detail = '') {
    if (condition) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${detail}`); }
}

const html = `<article>
Read the <a href="https://github.com/vllm-project/vllm">Source code</a>,
the <a href="https://github.com/vllm-project/vllm/pull/1234">PR #1234</a>,
this <a href="https://arxiv.org/abs/2402.12345">Original paper</a> and the
<a href="/docs/usage">docs/usage</a> guide.
Skip <a href="#section">anchor</a>, <a href="/login">login</a>,
<a href="https://github.com/vllm-project/vllm?utm_source=x">duplicate</a>,
<a href="https://www.google-analytics.com/collect">analytics</a>,
<a href="mailto:x@y.z">mail</a>.
</article>`;

const fromHtml = linksFromHtml(html, 'https://example.org/article');
const htmlUrls = fromHtml.links.map((l) => l.url);
check('repo discovered', htmlUrls.includes('https://github.com/vllm-project/vllm'));
check('pull request discovered', htmlUrls.includes('https://github.com/vllm-project/vllm/pull/1234'));
check('paper discovered', htmlUrls.includes('https://arxiv.org/abs/2402.12345'));
check('relative doc resolved', htmlUrls.includes('https://example.org/docs/usage'));
check('utm duplicate deduped', htmlUrls.filter((u) => u.includes('vllm-project/vllm')).length === 2, JSON.stringify(htmlUrls));
check('anchor skipped', !htmlUrls.includes('https://example.org/article#section'));
check('login skipped', !htmlUrls.some((u) => u.endsWith('/login')));
check('analytics skipped', !htmlUrls.some((u) => u.includes('google-analytics')));
check('mailto skipped', !htmlUrls.some((u) => u.startsWith('mailto')));
check('types classified', fromHtml.links.find((l) => l.url.includes('/pull/'))?.type === 'pull_request',
    JSON.stringify(fromHtml.links.map((l) => l.type)));
check('paper type', fromHtml.links.find((l) => l.url.includes('arxiv'))?.type === 'paper');
check('anchor text kept', fromHtml.links.find((l) => l.url.endsWith('/vllm'))?.anchor === 'Source code');

const text = `We relied on https://github.com/triton-lang/triton and https://arxiv.org/abs/2105.07531,
plus https://example.org/article itself. See https://pytorch.org/docs/stable/ for the manual.`;
const fromText = linksFromText(text, 'https://example.org/article');
check('text repo found', fromText.links.some((l) => l.url === 'https://github.com/triton-lang/triton'));
check('text paper found', fromText.links.some((l) => l.type === 'paper'));
check('self url excluded', !fromText.links.some((l) => l.url === 'https://example.org/article'));
check('trailing period trimmed', fromText.links.some((l) => l.url === 'https://arxiv.org/abs/2105.07531'));

check('canonical strips utm', canonicalUrl('https://www.example.com/a/?utm_source=x&id=2') === 'https://example.com/a?id=2',
    canonicalUrl('https://www.example.com/a/?utm_source=x&id=2'));
check('canonical strips trailing slash', canonicalUrl('https://example.com/a/') === 'https://example.com/a');

const prefixes = linksFromHtml(
    '<a href="https://docs.vllm.ai/">Documentation</a> <a href="https://discuss.vllm.ai/">User Forum</a>' +
    ' <a href="https://benchmarks.example.org/x">Benchmarks</a> <a href="https://arxiv.org/abs/2309.06180">Paper</a>',
    'https://example.org/article');
check('docs.* host is documentation', prefixes.links.find((l) => l.url.includes('docs.vllm.ai'))?.type === 'documentation',
    JSON.stringify(prefixes.links));
check('discuss.* host is forum', prefixes.links.find((l) => l.url.includes('discuss.vllm.ai'))?.type === 'discussion_forum');
check('benchmarks.* host is benchmark', prefixes.links.find((l) => l.url.includes('benchmarks.'))?.type === 'benchmark');
check('arxiv paper stays paper', prefixes.links.find((l) => l.url.includes('arxiv'))?.type === 'paper');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
