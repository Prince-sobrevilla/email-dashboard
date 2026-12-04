import { Head, useForm } from '@inertiajs/react';
import { LoaderCircle } from 'lucide-react';
import { FormEventHandler } from 'react';

import InputError from '@/components/input-error';
import TextLink from '@/components/text-link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AuthLayout from '@/layouts/auth-layout';

type RegisterForm = {
    token: string;
    name: string;
    email: string;
    password: string;
    password_confirmation: string;
};

interface Props {
    /** Present only for a valid, unused, unexpired invitation. */
    invitation: { email: string; token: string } | null;
    invalidToken: boolean;
}

/** Invitation-only sign-up. Without a valid invitation the page explains how to get one; the server enforces the same. */
export default function Register({ invitation, invalidToken }: Props) {
    if (!invitation) {
        return (
            <AuthLayout
                title={invalidToken ? 'This invitation can’t be used' : 'Sign-up is by invitation'}
                description={
                    invalidToken
                        ? 'The link is invalid, has expired, was revoked, or was already used. Ask the owner of this Email Dashboard for a new invitation.'
                        : 'Email Dashboard accounts are created from an invitation link sent by the owner. Ask them for one.'
                }
            >
                <Head title="Register" />
                <div className="text-muted-foreground text-center text-sm">
                    Already have an account? <TextLink href={route('login')}>Log in</TextLink>
                </div>
            </AuthLayout>
        );
    }
    return <InvitedRegistration invitation={invitation} />;
}

function InvitedRegistration({ invitation }: { invitation: NonNullable<Props['invitation']> }) {
    const { data, setData, post, processing, errors, reset } = useForm<RegisterForm>({
        token: invitation.token,
        name: '',
        email: invitation.email,
        password: '',
        password_confirmation: '',
    });

    const submit: FormEventHandler = (e) => {
        e.preventDefault();
        post(route('register'), {
            onFinish: () => reset('password', 'password_confirmation'),
        });
    };

    return (
        <AuthLayout title="Create your account" description="You were invited to Email Dashboard. Choose your name and a password.">
            <Head title="Register" />
            <form className="flex flex-col gap-6" onSubmit={submit}>
                <div className="grid gap-6">
                    <div className="grid gap-2">
                        <Label htmlFor="name">Name</Label>
                        <Input
                            id="name"
                            type="text"
                            required
                            autoFocus
                            tabIndex={1}
                            autoComplete="name"
                            value={data.name}
                            onChange={(e) => setData('name', e.target.value)}
                            disabled={processing}
                            placeholder="Full name"
                        />
                        <InputError message={errors.name} className="mt-2" />
                    </div>

                    <div className="grid gap-2">
                        <Label htmlFor="email">Email address</Label>
                        <Input
                            id="email"
                            type="email"
                            required
                            tabIndex={2}
                            autoComplete="email"
                            value={data.email}
                            readOnly
                            aria-describedby="email-note"
                        />
                        <p id="email-note" className="text-muted-foreground text-xs">
                            The invitation is for this address.
                        </p>
                        <InputError message={errors.email ?? errors.token} />
                    </div>

                    <div className="grid gap-2">
                        <Label htmlFor="password">Password</Label>
                        <Input
                            id="password"
                            type="password"
                            required
                            tabIndex={3}
                            autoComplete="new-password"
                            value={data.password}
                            onChange={(e) => setData('password', e.target.value)}
                            disabled={processing}
                            placeholder="Password"
                        />
                        <InputError message={errors.password} />
                    </div>

                    <div className="grid gap-2">
                        <Label htmlFor="password_confirmation">Confirm password</Label>
                        <Input
                            id="password_confirmation"
                            type="password"
                            required
                            tabIndex={4}
                            autoComplete="new-password"
                            value={data.password_confirmation}
                            onChange={(e) => setData('password_confirmation', e.target.value)}
                            disabled={processing}
                            placeholder="Confirm password"
                        />
                        <InputError message={errors.password_confirmation} />
                    </div>

                    <Button type="submit" className="mt-2 w-full" tabIndex={5} disabled={processing}>
                        {processing && <LoaderCircle className="h-4 w-4 animate-spin" />}
                        Create account
                    </Button>
                </div>

                <div className="text-muted-foreground text-center text-sm">
                    Already have an account?{' '}
                    <TextLink href={route('login')} tabIndex={6}>
                        Log in
                    </TextLink>
                </div>
            </form>
        </AuthLayout>
    );
}
