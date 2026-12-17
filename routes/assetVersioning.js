// Long browser caching for scripts and stylesheets, safely.
//
// HTML pages are served with each local .js/.css reference stamped
// "?v=<content hash>", and JS modules get their relative imports stamped the
// same way. A request whose ?v= matches the file's current hash is cached for
// a year (immutable); anything else is served with revalidation as before.
//
// The hash covers the file's *served* content — for a module that includes
// the stamps of everything it imports — so editing any file, even deep in an
// import chain and even without a new commit or a restart, changes the URLs
// all the way up to the page and browsers fetch the new code straight away.
// HTML itself is always revalidated (no-cache + ETag/304).
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { init as lexerReady, parse as parseModule } from 'es-module-lexer';

await lexerReady;

const ASSET_REF = /(\s(?:src|href)=["'])([^"'?#]+\.(?:js|css))(\?[^"'#]*)?(["'])/gi;
const IS_EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i; // https:, data:, blob:, //cdn…
const RELATIVE_SPEC = /^\.{1,2}\//;

const hashOf = text => crypto.createHash('sha1').update(text).digest('base64url').slice(0, 10);

/** Set v=<stamp> on a URL/specifier, keeping any query it already has. */
export function withVersion(url, stamp) {
    const [beforeHash, frag] = String(url).split('#');
    const [base, query = ''] = beforeHash.split('?');
    const params = new URLSearchParams(query);
    params.set('v', stamp);
    return `${base}?${params.toString()}${frag !== undefined ? '#' + frag : ''}`;
}

/** Real import specifiers in a JS source (static + string-literal dynamic). Never strings/comments. */
export function findRelativeImports(src) {
    let imports;
    try { [imports] = parseModule(src); } catch (_) { return []; } // not parseable as a module → leave alone
    return imports
        .filter(i => typeof i.n === 'string' && RELATIVE_SPEC.test(i.n))
        .map(i => {
            // Static imports: s..e is the specifier text without quotes.
            // Dynamic import('…'): s..e is the whole argument, quotes included.
            let s = i.s, e = i.e;
            if (i.d > -1) {
                const q = src[s];
                if ((q !== '"' && q !== "'") || src[e - 1] !== q) return null; // template / expression
                s += 1; e -= 1;
            }
            return { s, e, spec: src.slice(s, e) };
        })
        .filter(Boolean);
}

/** Replace import specifiers using stampFor(spec) → stamp|null. */
export function rewriteImports(src, imports, stampFor) {
    let out = src;
    for (const imp of [...imports].sort((a, b) => b.s - a.s)) {
        const stamp = stampFor(imp.spec);
        if (stamp) out = out.slice(0, imp.s) + withVersion(imp.spec, stamp) + out.slice(imp.e);
    }
    return out;
}

/**
 * @param {string} publicDir  absolute path of the static root
 * @param {object} [opts]
 * @param {string[]} [opts.skip]  HTML paths handled elsewhere (e.g. '/cms.html')
 */
export function createAssetVersioning(publicDir, { skip = [] } = {}) {
    const root = path.resolve(publicDir);

    const rel = abs => path.relative(root, abs).split(path.sep).join('/');

    // Same rules express.static applies: stay inside the root, no dot-segments.
    function toAbs(urlPath) {
        let decoded;
        try { decoded = decodeURIComponent(urlPath); } catch (_) { return null; }
        if (decoded.includes('\0')) return null;
        const abs = path.join(root, decoded);
        if (!abs.startsWith(root + path.sep)) return null;
        if (rel(abs).split('/').some(seg => seg.startsWith('.'))) return null;
        return abs;
    }

    // Source files read so far: abs → { mtimeMs, size, src, imports, deps:[{spec, abs}] }
    let files = new Map();
    const missing = new Set();
    // Computed served content: abs → { stamp, out }. Cleared whenever any known file changes.
    let results = new Map();

    // At most every RECHECK_MS, re-stat every file seen so far; any edit,
    // deletion or newly-appeared file invalidates all computed stamps, so a
    // change anywhere in an import chain shows up within a couple of seconds
    // even without a restart.
    const RECHECK_MS = 2000;
    let lastCheck = Date.now();
    async function revalidate() {
        if (Date.now() - lastCheck < RECHECK_MS) return;
        lastCheck = Date.now();
        let changed = false;
        await Promise.all([
            ...[...files].map(async ([abs, f]) => {
                try {
                    const st = await fs.stat(abs);
                    if (st.mtimeMs !== f.mtimeMs || st.size !== f.size) changed = true;
                } catch (_) { changed = true; }
            }),
            ...[...missing].map(async abs => {
                try { await fs.stat(abs); changed = true; } catch (_) { /* still missing */ }
            }),
        ]);
        if (changed) { files = new Map(); missing.clear(); results = new Map(); }
    }

    async function loadFile(abs) {
        const known = files.get(abs);
        if (known) return known;
        let st, src;
        try {
            st = await fs.stat(abs);
            if (!st.isFile()) throw new Error('not a file');
            src = await fs.readFile(abs, 'utf8');
        } catch (err) { missing.add(abs); throw err; }
        const imports = abs.endsWith('.js') ? findRelativeImports(src) : [];
        const dir = path.posix.dirname('/' + rel(abs));
        const f = {
            mtimeMs: st.mtimeMs, size: st.size, src, imports,
            deps: imports.map(i => ({ spec: i.spec, abs: toAbs(path.posix.join(dir, i.spec.split(/[?#]/)[0])) })),
        };
        files.set(abs, f);
        return f;
    }

    // Served content + stamp for a .js/.css file. Modules that import each
    // other in a loop (strongly connected components) share one content key,
    // so every member gets the same stamp whichever file is requested first —
    // otherwise one module could load under two URLs and run twice.
    // Throws if the requested file itself can't be read.
    async function build(entry) {
        const done = results.get(entry);
        if (done) return done;

        // 1. Load the reachable, not-yet-computed graph.
        const nodes = new Map();
        const todo = [entry];
        while (todo.length) {
            const abs = todo.pop();
            if (nodes.has(abs) || results.has(abs)) continue;
            let f;
            try { f = await loadFile(abs); } catch (err) { if (abs === entry) throw err; continue; }
            nodes.set(abs, f);
            f.deps.forEach(d => { if (d.abs && !nodes.has(d.abs) && !results.has(d.abs)) todo.push(d.abs); });
        }

        // 2. Tarjan's SCC — emits components dependencies-first.
        const index = new Map(), low = new Map(), onStack = new Set(), stack = [], sccs = [];
        let counter = 0;
        const visit = v => {
            index.set(v, counter); low.set(v, counter); counter++;
            stack.push(v); onStack.add(v);
            for (const { abs: w } of nodes.get(v).deps) {
                if (!w || !nodes.has(w)) continue;
                if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); }
                else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
            }
            if (low.get(v) === index.get(v)) {
                const comp = [];
                let w;
                do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
                sccs.push(comp);
            }
        };
        for (const v of nodes.keys()) if (!index.has(v)) visit(v);

        // 3. Stamp each component from its members' sources + outside deps' stamps.
        for (const comp of sccs) {
            const members = comp.sort((a, b) => (rel(a) < rel(b) ? -1 : 1));
            const inside = new Set(members);
            const outside = new Set();
            members.forEach(m => nodes.get(m).deps.forEach(d => {
                if (!inside.has(d.abs)) outside.add(`${d.spec}=${(d.abs && results.get(d.abs)?.stamp) || '-'}`);
            }));
            const key = hashOf(members.map(m => rel(m) + '\0' + nodes.get(m).src).join('\0') + '\0' + [...outside].sort().join(','));
            members.forEach(m => results.set(m, { stamp: hashOf(key + rel(m)), out: null }));
            members.forEach(m => {
                const f = nodes.get(m);
                const stampFor = spec => {
                    const dep = f.deps.find(d => d.spec === spec);
                    return (dep?.abs && results.get(dep.abs)?.stamp) || null;
                };
                results.get(m).out = f.imports.length ? rewriteImports(f.src, f.imports, stampFor) : f.src;
            });
        }
        return results.get(entry);
    }

    async function stampHtml(html, pageDir) {
        // One at a time: builds share the result cache, and later refs mostly hit it.
        const stamps = [];
        for (const [, , url] of html.matchAll(ASSET_REF)) {
            let stamp = null;
            const abs = IS_EXTERNAL.test(url) ? null : toAbs(url.startsWith('/') ? url : path.posix.join(pageDir, url));
            if (abs) { try { stamp = (await build(abs)).stamp; } catch (_) { /* not found → leave as is */ } }
            stamps.push(stamp);
        }
        let i = 0;
        return html.replace(ASSET_REF, (m, pre, url, query, quote) => {
            const stamp = stamps[i++];
            return stamp ? `${pre}${withVersion(url + (query || ''), stamp)}${quote}` : m;
        });
    }

    // GET /…/page.html (and /) → HTML with asset URLs stamped.
    async function htmlMiddleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        let p = req.path;
        if (p === '/') p = '/index.html';
        if (!p.endsWith('.html') || skip.includes(p)) return next();
        const abs = toAbs(p);
        if (!abs) return next();
        try {
            await revalidate();
            const html = await fs.readFile(abs, 'utf8');
            const out = await stampHtml(html, path.posix.dirname(p));
            res.set('Cache-Control', 'no-cache');
            res.type('html').send(out); // Express adds an ETag and answers 304s
        } catch (_) {
            next(); // missing/unreadable → let the next handler (static / 404) deal with it
        }
    }

    // GET /…/file.js?v=… (or .css) → content with its imports stamped. With the
    // current stamp it's cached for a year; with an outdated one (the file changed
    // since the page was served) the current content is served uncached, still
    // with stamped imports so no module ends up loaded under two URLs.
    // No ?v= at all falls through to express.static as before.
    async function assetMiddleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        if (!/\.(?:js|css)$/i.test(req.path) || typeof req.query.v !== 'string') return next();
        const abs = toAbs(req.path);
        if (!abs) return next();
        try {
            await revalidate();
            const { out, stamp } = await build(abs);
            res.set('Cache-Control', stamp === req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
            res.type(abs.endsWith('.css') ? 'css' : 'application/javascript').send(out);
        } catch (_) {
            next();
        }
    }

    return { htmlMiddleware, assetMiddleware };
}
