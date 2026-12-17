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

    // For express.static's setHeaders: cache stamped assets for a year.
    function setStaticHeaders(res, filePath) {
        if (/\.(?:js|css)$/i.test(filePath) && res.req?.query?.v === assetVersion) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }

    return { assetVersion, htmlMiddleware, setStaticHeaders };
}
