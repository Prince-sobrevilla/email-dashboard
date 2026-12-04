import '../css/app.css';

import { createInertiaApp, router } from '@inertiajs/react';
import { resolvePageComponent } from 'laravel-vite-plugin/inertia-helpers';
import { createRoot } from 'react-dom/client';
import { route as routeFn } from 'ziggy-js';
import { initializeTheme, syncAppearance, type Appearance } from './hooks/use-appearance';

declare global {
    const route: typeof routeFn;
}

const appName = import.meta.env.VITE_APP_NAME || 'Email Dashboard';

createInertiaApp({
    title: (title) => `${title} - ${appName}`,
    resolve: (name) => resolvePageComponent(`./pages/${name}.tsx`, import.meta.glob('./pages/**/*.tsx')),
    setup({ el, App, props }) {
        const root = createRoot(el);
        const themeOf = (p: Record<string, unknown>) => (p.preferences as { theme?: Appearance } | null)?.theme;
        syncAppearance(themeOf(props.initialPage.props));
        router.on('navigate', (event) => syncAppearance(themeOf(event.detail.page.props)));

        root.render(<App {...props} />);
    },
    progress: {
        color: '#7054d4',
    },
});

// This will set light / dark mode on load...
initializeTheme();
