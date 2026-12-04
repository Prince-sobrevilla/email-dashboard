<?php

namespace App\Http\Controllers\Mail;

use App\Http\Controllers\Controller;
use App\Models\EmailAccount;
use App\Services\EmailAccountService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

/** `{account}` is bound through the signed-in user's accounts (AppServiceProvider), so these never see another user's account. */
class EmailAccountController extends Controller
{
    public function __construct(private EmailAccountService $accounts) {}

    public function update(Request $request, EmailAccount $account): RedirectResponse
    {
        $data = $request->validate([
            'nickname' => ['sometimes', 'required', 'string', 'max:60'],
            'color' => ['sometimes', 'required', Rule::in(EmailAccount::COLORS)],
            'icon' => ['sometimes', 'required', Rule::in(EmailAccount::ICONS)],
            'signature' => ['sometimes', 'nullable', 'string', 'max:2000'],
            'notificationsMuted' => ['sometimes', 'boolean'],
        ]);

        $this->accounts->update($account, $data);

        return back();
    }

    public function reorder(Request $request): RedirectResponse
    {
        $data = $request->validate([
            'ids' => ['required', 'array', 'max:1000'],
            'ids.*' => ['required', 'integer'],
        ]);

        $this->accounts->reorder($request->user(), $data['ids']);

        return back();
    }

    public function makeDefault(EmailAccount $account): RedirectResponse
    {
        $this->accounts->makeDefault($account);

        return back();
    }

    public function clearCache(Request $request, EmailAccount $account): RedirectResponse
    {
        $request->validate(['confirm' => ['required', 'accepted']]);
        $this->accounts->clearCache($account);

        return back();
    }
}
