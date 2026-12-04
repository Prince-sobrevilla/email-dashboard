<?php

namespace App\Services\Mail;

use Symfony\Component\HtmlSanitizer\HtmlSanitizer;
use Symfony\Component\HtmlSanitizer\HtmlSanitizerConfig;
use Symfony\Component\HtmlSanitizer\Visitor\AttributeSanitizer\AttributeSanitizerInterface;

/**
 * Server-side allowlist sanitizer for untrusted mail HTML (symfony/html-sanitizer, DECISIONS D-035).
 * No scripts, event handlers, frames, forms, objects, <style>/<link>/<meta>/<base>, or unsafe URL schemes.
 * Remote images are dropped unless the reader opts in; `cid:` images become data: URIs from the
 * message's own inline parts. The result is shown in a sandboxed iframe with a strict CSP (EMAIL_RENDERING.md).
 */
class MailHtmlSanitizer
{
    public const MAX_INPUT = 2_000_000;

    /**
     * @param  array<string, string>  $cidImages  Content-ID (without <>) => data: URI
     * @return array{html: string, remoteImages: int}
     */
    public function email(string $html, bool $allowRemoteImages = false, array $cidImages = []): array
    {
        $remote = self::countRemoteImages($html);

        // cid: references point at the message's own inline parts: swap them for data: URIs before sanitizing,
        // so the sanitizer still checks the result; unknown ones become empty.
        $html = preg_replace_callback('/(?<![\w-])src\s*=\s*(["\']?)\s*cid:([^"\'\s>]+)\1/i', function ($m) use ($cidImages) {
            $id = trim(html_entity_decode($m[2], ENT_QUOTES | ENT_HTML5), '<>');

            return 'src="'.htmlspecialchars($cidImages[$id] ?? '', ENT_QUOTES).'"';
        }, $html) ?? '';

        $clean = (new HtmlSanitizer($this->config($allowRemoteImages)))->sanitize($html);

        return ['html' => $clean, 'remoteImages' => $allowRemoteImages ? 0 : $remote];
    }

    /** Drafts (KNOWN_ISSUES 18): same allowlist, no remote or cid images, links kept. */
    public function draft(?string $html): ?string
    {
        return $html === null ? null : (new HtmlSanitizer($this->config(false)))->sanitize($html);
    }

    /** Remote image references (img src/srcset/background attributes and CSS url()) that a reader would load. */
    public static function countRemoteImages(string $html): int
    {
        return preg_match_all('/(?:(?<![\w-])(?:src|srcset|background|poster)\s*=\s*["\']?\s*|(?:url|image-set)\(\s*["\']?\s*)(?:https?:)?\/\//i', $html);
    }

    private function config(bool $remoteImages): HtmlSanitizerConfig
    {
        $media = $remoteImages ? ['data', 'https', 'http'] : ['data'];

        $config = (new HtmlSanitizerConfig)
            ->allowSafeElements()
            ->allowLinkSchemes(['https', 'http', 'mailto'])
            ->allowRelativeLinks(false)
            ->allowMediaSchemes($media)
            ->allowRelativeMedias(false)
            // srcset can carry several URLs in one value, which the scheme check does not cover.
            ->dropAttribute('srcset', '*')
            ->dropAttribute('imagesrcset', '*')
            ->dropAttribute('background', '*')
            ->dropAttribute('ping', '*')
            ->dropElement('style')
            ->forceAttribute('a', 'rel', 'noopener noreferrer nofollow')
            ->forceAttribute('a', 'target', '_blank')
            ->withMaxInputLength(self::MAX_INPUT)
            ->withAttributeSanitizer(new StyleAttributeSanitizer($remoteImages));

        foreach (['style', 'align', 'valign', 'bgcolor', 'color', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'face', 'size'] as $attribute) {
            $config = $config->allowAttribute($attribute, '*');
        }

        return $config;
    }
}

/** Inline `style` values: no url() unless remote images are allowed (then https only), no legacy script hooks. */
final class StyleAttributeSanitizer implements AttributeSanitizerInterface
{
    public function __construct(private bool $remoteImages) {}

    public function getSupportedElements(): ?array
    {
        return null;
    }

    public function getSupportedAttributes(): ?array
    {
        return ['style'];
    }

    public function sanitizeAttribute(string $element, string $attribute, string $value, HtmlSanitizerConfig $config): ?string
    {
        // Decode CSS escapes first so "u\72l(" or "expr\65ssion" cannot slip past the checks below.
        $css = preg_replace_callback('/\\\\([0-9a-f]{1,6})\s?/i', fn ($m) => mb_chr((int) hexdec($m[1])) ?: '', $value) ?? '';
        $css = str_replace(['\\', "\0"], '', $css);
        $css = preg_replace('#/\*.*?\*/#s', '', $css) ?? '';

        // image-set()/cross-fade()/element() can load images without url(); mail never needs them.
        if (preg_match('/expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import|image-set\s*\(|cross-fade\s*\(|element\s*\(/i', $css)) {
            return null;
        }

        $css = preg_replace_callback('/url\(\s*([\'"]?)(.*?)\1\s*\)/i', function ($m) {
            $url = trim($m[2]);
            if (str_starts_with(strtolower($url), 'data:image/')) {
                return $m[0];
            }

            return $this->remoteImages && preg_match('#^https://#i', $url) ? 'url("'.str_replace('"', '', $url).'")' : 'none';
        }, $css) ?? '';

        // Anything url()-shaped left over (unbalanced, nested) is dropped rather than guessed at.
        if (preg_match('/url\s*\(/i', preg_replace('/url\("(?:https:\/\/|data:image\/)[^"]*"\)/i', '', $css) ?? '')) {
            return null;
        }

        return mb_substr(trim($css), 0, 4000);
    }
}
