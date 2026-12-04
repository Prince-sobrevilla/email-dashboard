import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Shows server-sanitized email HTML (EMAIL_RENDERING.md). Second and third layers of defence:
 * - sandboxed iframe without allow-scripts: no script can run even if something slipped through;
 *   allow-same-origin only lets this page measure the height; popups let links open in a new tab;
 * - a Content-Security-Policy inside the frame: no scripts, frames, forms or fonts from the web, and
 *   no remote images unless the reader chose to load them.
 * The email's own CSS cannot reach the dashboard, because it lives in its own document.
 */
export function HtmlBody({ html, allowRemoteImages, title }: { html: string; allowRemoteImages: boolean; title: string }) {
    const frame = useRef<HTMLIFrameElement>(null);
    const [height, setHeight] = useState(120);

    const csp = [
        "default-src 'none'",
        `img-src data:${allowRemoteImages ? ' https: http:' : ''}`,
        "style-src 'unsafe-inline'",
        "base-uri 'none'",
        "form-action 'none'",
    ].join('; ');

    const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>html,body{margin:0;padding:0;background:#fff}body{font:14px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#2c2c3a;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}a{color:#5b4bd8}</style></head><body>${html}</body></html>`;

    const measure = useCallback(() => {
        const body = frame.current?.contentDocument?.documentElement;
        if (body) setHeight(Math.min(Math.max(body.scrollHeight, 40), 20000));
    }, []);

    useEffect(() => {
        const el = frame.current;
        if (!el) return;
        let observer: ResizeObserver | null = null;
        const onLoad = () => {
            measure();
            const body = el.contentDocument?.body;
            if (body && typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(measure);
                observer.observe(body);
            }
        };
        el.addEventListener('load', onLoad);
        return () => {
            el.removeEventListener('load', onLoad);
            observer?.disconnect();
        };
    }, [doc, measure]);

    return (
        <iframe
            ref={frame}
            title={title}
            srcDoc={doc}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
            className="w-full max-w-[760px] rounded-[10px] border-0 bg-white"
            style={{ height }}
        />
    );
}
