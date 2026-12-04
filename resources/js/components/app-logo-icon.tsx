import { Mail, type LucideProps } from 'lucide-react';

/** Email Dashboard mark: the mail glyph from the Figma "Mail mark" (node 4:7). Stroke icon, so do not apply fill classes. */
export default function AppLogoIcon(props: LucideProps) {
    return <Mail strokeWidth={1.7} {...props} />;
}
