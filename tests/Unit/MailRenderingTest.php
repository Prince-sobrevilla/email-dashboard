<?php

namespace Tests\Unit;

use App\Services\Mail\GmailMessageParser;
use App\Services\Mail\MailHtmlSanitizer;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/** Phase 05: MIME parsing and HTML sanitization with synthetic, hostile input. */
class MailRenderingTest extends TestCase
{
    private static function b64(string $s): string
    {
        return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
    }

    public static function hostileHtml(): array
    {
        return [
            'script' => ['<script>alert(1)</script>', '<script'],
            'event handler' => ['<div onmouseover="alert(1)">x</div>', 'onmouseover'],
            'svg onload' => ['<svg onload="alert(1)"><circle/></svg>', 'onload'],
            'javascript link' => ['<a href="javascript:alert(1)">x</a>', 'javascript:'],
            'entity-encoded javascript' => ['<a href="jav&#x61;script:alert(1)">x</a>', 'script:'],
            'data html link' => ['<a href="data:text/html,<script>alert(1)</script>">x</a>', 'data:text/html'],
            'iframe' => ['<iframe src="https://evil.example"></iframe>', 'iframe'],
            'object' => ['<object data="https://evil.example/x.swf"></object>', 'object'],
            'embed' => ['<embed src="https://evil.example/x">', 'embed'],
            'form' => ['<form action="https://evil.example"><input name="p"></form>', 'form'],
            'meta refresh' => ['<meta http-equiv="refresh" content="0;url=https://evil.example">', 'refresh'],
            'base' => ['<base href="https://evil.example/">', 'base'],
            'style block' => ['<style>body{display:none}</style>', 'display:none'],
            'css expression' => ['<p style="width:expression(alert(1))">x</p>', 'expression'],
            'escaped css url' => ['<p style="background:u\\72l(https://t.example/x)">x</p>', 't.example'],
            'css import' => ['<p style="@import url(https://t.example/a.css)">x</p>', 't.example'],
            'remote img' => ['<img src="https://t.example/pixel.gif">', 't.example'],
            'protocol-relative img' => ['<img src="//t.example/pixel.gif">', 't.example'],
            'srcset' => ['<img srcset="https://t.example/a.png 2x">', 't.example'],
            'table background' => ['<table background="https://t.example/bg.png"><tr><td>x</td></tr></table>', 't.example'],
            'link stylesheet' => ['<link rel="stylesheet" href="https://t.example/a.css">', 't.example'],
            'css image-set' => ['<p style="background-image:image-set(&quot;https://t.example/x.png&quot; 1x)">x</p>', 't.example'],
            'mathml xlink' => ['<math><a xlink:href="javascript:alert(1)">x</a></math>', 'javascript'],
        ];
    }

    #[DataProvider('hostileHtml')]
    public function test_hostile_html_is_neutralized(string $html, string $mustNotContain): void
    {
        $clean = app(MailHtmlSanitizer::class)->email('<p>keep</p>'.$html)['html'];

        $this->assertStringNotContainsStringIgnoringCase($mustNotContain, $clean);
        $this->assertStringContainsString('<p>keep</p>', $clean);
    }

    public function test_links_open_safely_and_formatting_survives(): void
    {
        $clean = app(MailHtmlSanitizer::class)->email('<table width="600" bgcolor="#ffffff"><tr><td style="color:#333;padding:8px"><a href="https://ok.example/x">Go</a></td></tr></table>')['html'];

        $this->assertStringContainsString('href="https://ok.example/x" rel="noopener noreferrer nofollow" target="_blank"', $clean);
        $this->assertStringContainsString('style="color:#333;padding:8px"', $clean);
        $this->assertStringContainsString('width="600"', $clean);
    }

    public function test_remote_image_count_is_reported(): void
    {
        $result = app(MailHtmlSanitizer::class)->email('<img src="https://a.example/1.png"><img src="http://b.example/2.png"><img src="data:image/png;base64,AA==">');

        $this->assertSame(2, $result['remoteImages']);
        $this->assertStringContainsString('data:image/png;base64,AA==', html_entity_decode($result['html']));
    }

    public function test_nested_multipart_with_charsets_and_attachments(): void
    {
        $message = ['id' => 'm1', 'threadId' => 't1', 'labelIds' => ['INBOX'], 'internalDate' => '1700000000000', 'payload' => [
            'mimeType' => 'multipart/mixed',
            'headers' => [
                ['name' => 'From', 'value' => '"Doe, Jane" <Jane@Example.TEST>'],
                ['name' => 'To', 'value' => 'a@example.test, "B, Bee" <b@example.test>'],
                ['name' => 'Subject', 'value' => '=?UTF-8?B?w4ljaG8=?='],
            ],
            'parts' => [
                ['mimeType' => 'multipart/alternative', 'parts' => [
                    ['mimeType' => 'text/plain', 'headers' => [['name' => 'Content-Type', 'value' => 'text/plain; charset="ISO-8859-1"']], 'body' => ['data' => self::b64("Caf\xE9")]],
                    ['mimeType' => 'text/html', 'headers' => [['name' => 'Content-Type', 'value' => 'text/html; charset=windows-1252']], 'body' => ['data' => self::b64("<p>\x93quoted\x94</p>")]],
                ]],
                ['mimeType' => 'application/pdf', 'filename' => 'a/b\\c.pdf', 'body' => ['attachmentId' => 'ATT1', 'size' => 1234]],
                ['mimeType' => 'message/rfc822', 'filename' => 'fwd.eml', 'body' => ['attachmentId' => 'ATT2', 'size' => 99]],
            ],
        ]];

        $parsed = GmailMessageParser::full($message);

        $this->assertSame('Café', $parsed['text']);
        $this->assertSame('<p>“quoted”</p>', $parsed['html']);
        $this->assertSame('Écho', $parsed['subject']);
        $this->assertSame(['name' => 'Doe, Jane', 'email' => 'jane@example.test'], $parsed['from']);
        $this->assertSame(['a@example.test', 'b@example.test'], array_column($parsed['to'], 'email'));
        $this->assertSame(['a_b_c.pdf', 'fwd.eml'], array_column($parsed['attachments'], 'filename'));
        $this->assertSame('2023-11-14T22:13:20Z', $parsed['date']);
    }

    public function test_real_length_attachment_ids_are_kept(): void
    {
        // Gmail attachment IDs are often ~400 chars (found live in Phase 06B: such files were missing from the reader).
        $long = str_repeat('ANGjdJ_x-9', 40).'abcd';
        $part = fn (string $id) => ['mimeType' => 'text/plain', 'filename' => 'notes.txt', 'body' => ['attachmentId' => $id, 'size' => 39]];
        $message = ['id' => 'm1', 'payload' => ['mimeType' => 'multipart/mixed', 'parts' => [
            ['mimeType' => 'text/plain', 'body' => ['data' => rtrim(strtr(base64_encode('hi'), '+/', '-_'), '=')]],
            $part($long),
            $part('bad id/../x'),
        ]]];

        $files = GmailMessageParser::full($message)['attachments'];

        $this->assertCount(1, $files, 'the long ID is kept; an unsafe ID is still refused');
        $this->assertSame([404, 'notes.txt'], [strlen($files[0]['attachmentId']), $files[0]['filename']]);
    }

    public function test_malformed_messages_do_not_throw(): void
    {
        $broken = ['id' => 'm', 'threadId' => 't', 'payload' => ['mimeType' => 'multipart/mixed', 'parts' => ['nope', ['mimeType' => 'text/plain', 'body' => ['data' => '!!!not base64']], ['mimeType' => 'text/html']]]];

        $parsed = GmailMessageParser::full($broken);

        $this->assertIsString($parsed['text']);
        $this->assertSame([], $parsed['attachments']);
        $this->assertSame(['name' => '', 'email' => ''], GmailMessageParser::full(['id' => 'x'])['from']);

        $deep = ['mimeType' => 'text/plain', 'body' => ['data' => self::b64('deep')]];
        for ($i = 0; $i < 50; $i++) {
            $deep = ['mimeType' => 'multipart/mixed', 'parts' => [$deep]];
        }
        $this->assertSame('', GmailMessageParser::full(['id' => 'd', 'threadId' => 'd', 'payload' => $deep])['text'], 'nesting is bounded');
    }

    public function test_unsafe_filenames_are_neutralized(): void
    {
        $this->assertSame('_.._etc_passwd', GmailMessageParser::filename('../../etc/passwd'));
        $this->assertSame('a  _b', GmailMessageParser::filename("a\r\n\"b"), 'no line breaks or quotes');
        $this->assertSame('', GmailMessageParser::filename('...'));
        $this->assertSame(200, mb_strlen(GmailMessageParser::filename(str_repeat('x', 500))));
    }
}
