<?php

namespace App\Services\Mail;

use App\Models\User;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use InvalidArgumentException;

/**
 * Files attached in the composer wait here until the message is sent or the draft saved. They are stored on the
 * private disk under a random name without extension (never served, never executed), owned by one user, and
 * removed after sending, on discard, or by app:prune-mail-cache after `upload_ttl_hours`.
 */
class MailUploadService
{
    public const DIR = 'mail-uploads';

    /** Gmail refuses these as attachments (executables and scripts), so they are refused before upload. */
    public const BLOCKED_EXTENSIONS = [
        'ade', 'adp', 'apk', 'appx', 'appxbundle', 'bat', 'cab', 'chm', 'cmd', 'com', 'cpl', 'diagcab', 'diagcfg', 'diagpack',
        'dll', 'dmg', 'ex', 'ex_', 'exe', 'hta', 'ins', 'isp', 'iso', 'jar', 'jnlp', 'js', 'jse', 'lib', 'lnk', 'mde', 'msc',
        'msi', 'msix', 'msixbundle', 'msp', 'mst', 'nsh', 'pif', 'ps1', 'scr', 'sct', 'shb', 'sys', 'vb', 'vbe', 'vbs', 'vhd',
        'vxd', 'wsc', 'wsf', 'wsh', 'xll',
    ];

    /** @return array{id: string, filename: string, mimeType: string, size: int} */
    public function store(User $user, UploadedFile $file): array
    {
        $name = GmailMessageParser::filename($file->getClientOriginalName()) ?: 'attachment';
        if (in_array(strtolower(pathinfo($name, PATHINFO_EXTENSION)), self::BLOCKED_EXTENSIONS, true)) {
            throw new InvalidArgumentException('Gmail does not allow this type of file to be attached (programs and scripts are blocked).');
        }
        // The type comes from the file's content (finfo), not from the browser.
        $mime = strtolower((string) $file->getMimeType());
        if (in_array($mime, ['application/x-dosexec', 'application/x-msdownload', 'application/x-executable', 'application/x-mach-binary'], true)) {
            throw new InvalidArgumentException('Gmail does not allow programs to be attached, whatever the file is called.');
        }
        if (! preg_match('#^[a-z0-9.+-]+/[a-z0-9.+-]+$#', $mime)) {
            $mime = 'application/octet-stream';
        }

        // Caps one user's pending uploads so the private disk cannot be filled (files leave after send or 24 h).
        $disk = Storage::disk('local');
        $pending = array_sum(array_map(fn ($f) => $disk->size($f), $disk->files(self::DIR.'/'.$user->id)));
        if ($pending + (int) $file->getSize() > (int) config('mailbox.upload_user_max_bytes')) {
            throw new InvalidArgumentException('Too many attachments are waiting to be sent. Send or remove some first.');
        }

        $id = (string) Str::uuid();
        $path = $file->storeAs(self::DIR.'/'.$user->id, $id, 'local');
        $meta = ['user_id' => $user->id, 'path' => $path, 'filename' => $name, 'mimeType' => $mime, 'size' => (int) $file->getSize()];
        Cache::put("mailbox:upload:{$id}", $meta, now()->addHours((int) config('mailbox.upload_ttl_hours')));

        return ['id' => $id, 'filename' => $name, 'mimeType' => $mime, 'size' => $meta['size']];
    }

    /** @return array{path: string, filename: string, mimeType: string, size: int}|null only the owner's own upload */
    public function find(User $user, string $id): ?array
    {
        if (! Str::isUuid($id)) {
            return null;
        }
        $meta = Cache::get("mailbox:upload:{$id}");

        return is_array($meta) && $meta['user_id'] === $user->id && Storage::disk('local')->exists($meta['path']) ? $meta : null;
    }

    public function bytes(array $meta): string
    {
        return (string) Storage::disk('local')->get($meta['path']);
    }

    public function delete(User $user, string $id): void
    {
        if ($meta = $this->find($user, $id)) {
            Storage::disk('local')->delete($meta['path']);
            Cache::forget("mailbox:upload:{$id}");
        }
    }

    /** Deletes uploads older than the retention time (abandoned composers). Returns how many were removed. */
    public function prune(): int
    {
        $disk = Storage::disk('local');
        $cutoff = now()->subHours((int) config('mailbox.upload_ttl_hours'))->getTimestamp();
        $removed = 0;
        foreach ($disk->allFiles(self::DIR) as $file) {
            if ($disk->lastModified($file) < $cutoff) {
                $disk->delete($file);
                $removed++;
            }
        }

        return $removed;
    }
}
