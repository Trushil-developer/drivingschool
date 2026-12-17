// Long browser caching for scripts and stylesheets, safely.
//
// Every HTML page is served with its local .js/.css references stamped
// "?v=<deploy version>" (the git commit the server started on). Requests that
// carry that stamp get a one-year immutable cache; a deploy changes the
// commit, so the next page load asks for new URLs and picks up the new files
// straight away. HTML itself is always revalidated, so it never goes stale.
// Files requested without ?v= (e.g. loaded dynamically from JS) keep the old
// revalidate-every-time behaviour.
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

function resolveVersion(rootDir) {
    try {
        return execSync('git rev-parse --short HEAD', { cwd: rootDir, stdio: ['ignore', 'pipe', 'ignore'] })
            .toString().trim();
    } catch (_) {
        return Date.now().toString(36);
    }
}

const ASSET_REF = /(\s(?:src|href)=["'])([^"'?#]+\.(?:js|css))(\?[^"'#]*)?(["'])/gi;

/** Stamp local .js/.css references in an HTML string with ?v=version. */
export function stampAssetUrls(html, version) {
    return html.replace(ASSET_REF, (m, pre, url, query, quote) => {
        if (/^(?:[a-z]+:)?\/\//i.test(url) || /^(?:data|blob):/i.test(url)) return m; // external / CDN
        const params = new URLSearchParams((query || '').slice(1));
        params.set('v', version);
        return `${pre}${url}?${params.toString()}${quote}`;
    });
}

// Relative ES-module specifiers: `from './x.js'`, `import './x.js'`, `import('./x.js')`.
const MODULE_REF = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"?#]+?\.js)(\?[^'"]*)?\2/g;

/** Stamp relative module imports in a JS source with ?v=version. */
export function stampModuleImports(js, version) {
    return js.replace(MODULE_REF, (m, pre, quote, url) => `${pre}${quote}${url}?v=${version}${quote}`);
}

/**
 * @param {string} publicDir  absolute path of the static root
 * @param {object} [opts]
 * @param {string[]} [opts.skip]  HTML paths handled elsewhere (e.g. '/cms.html')
 */
export function createAssetVersioning(publicDir, { skip = [], version } = {}) {
    const assetVersion = version || resolveVersion(path.dirname(publicDir));
    const cache = new Map(); // file -> { mtimeMs, html }

    function htmlMiddleware(req, res, next) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return next();
        let p = req.path;
        if (p === '/') p = '/index.html';
        if (!p.endsWith('.html') || skip.includes(p)) return next();

        const file = path.join(publicDir, p);
        if (!file.startsWith(publicDir + path.sep)) return next(); // no path traversal
        let stat;
        try { stat = fs.statSync(file); } catch (_) { return next(); }
        if (!stat.isFile()) return next();

        let entry = cache.get(file);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
            entry = { mtimeMs: stat.mtimeMs, html: stampAssetUrls(fs.readFileSync(file, 'utf8'), assetVersion) };
            cache.set(file, entry);
        }
        res.set('Cache-Control', 'no-cache');
        res.type('html').send(entry.html); // Express adds an ETag and answers 304s
    }

    // A stamped module's own imports would otherwise load unstamped (and be
    // re-checked on every page load), so stamp them too. Only files that
    // actually import something are rewritten; the rest go to express.static.
    const jsCache = new Map(); // file -> { mtimeMs, js } (js null = no imports)
    function moduleMiddleware(req, res, next) {
        if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.path.endsWith('.js') || req.query.v !== assetVersion) return next();
        const file = path.join(publicDir, req.path);
        if (!file.startsWith(publicDir + path.sep)) return next();
        let stat;
        try { stat = fs.statSync(file); } catch (_) { return next(); }
        if (!stat.isFile()) return next();

        let entry = jsCache.get(file);
        if (!entry || entry.mtimeMs !== stat.mtimeMs) {
            const src = fs.readFileSync(file, 'utf8');
            const out = stampModuleImports(src, assetVersion);
            entry = { mtimeMs: stat.mtimeMs, js: out === src ? null : out };
            jsCache.set(file, entry);
        }
        if (entry.js === null) return next();
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.type('application/javascript').send(entry.js);
    }

    // For express.static's setHeaders: cache stamped assets for a year.
    function setStaticHeaders(res, filePath) {
        if (/\.(?:js|css)$/i.test(filePath) && res.req?.query?.v === assetVersion) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }

    return { assetVersion, htmlMiddleware, moduleMiddleware, setStaticHeaders };
}
