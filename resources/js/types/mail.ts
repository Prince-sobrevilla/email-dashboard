/**
 * Mail domain types shared by the dashboard UI.
 * Phase 02 fills these from local demo fixtures; Phase 05 fills them from the Gmail-backed API.
 * Components must depend only on these types and on MailboxController, never on the demo store.
 */

export type MailProvider = 'gmail';

export type AccountColor = 'violet' | 'sage' | 'clay' | 'amber' | 'sky' | 'teal' | 'rose' | 'slate';

export type AccountIcon = 'briefcase' | 'home' | 'grid' | 'user' | 'heart' | 'globe' | 'book' | 'bag';

/** connected: tokens valid · error: last sync failed · reauth_required: token expired/revoked · disconnected: user disconnected, no cached mail */
export type AccountStatus = 'connected' | 'error' | 'reauth_required' | 'disconnected';

export interface MailAccount {
    id: string;
    provider: MailProvider;
    email: string;
    /** Google profile name. */
    name: string;
    /** User-chosen label shown in the UI, e.g. "Work". */
    nickname: string;
    color: AccountColor;
    icon: AccountIcon;
    avatarUrl: string | null;
    status: AccountStatus;
    statusMessage: string | null;
    unreadCount: number;
    lastSyncedAt: string | null;
    isDefault: boolean;
    signature: string;
    /** Real mode: Google granted gmail.modify (change mail, drafts, send). Absent in the demo, where everything is simulated. */
    canModify?: boolean;
    /** Real mode: no new-mail notifications from this account. */
    notificationsMuted?: boolean;
}

export type SystemFolder = 'inbox' | 'all' | 'starred' | 'sent' | 'drafts' | 'spam' | 'trash';

export type MailCategory = 'primary' | 'promotions' | 'social' | 'updates' | 'forums';

export interface MailLabel {
    id: string;
    accountId: string;
    name: string;
    color: AccountColor;
}

export interface Contact {
    name: string;
    email: string;
}

export interface Attachment {
    id: string;
    filename: string;
    mimeType: string;
    size: number;
}

export interface MailMessage {
    id: string;
    threadId: string;
    accountId: string;
    from: Contact;
    to: Contact[];
    cc: Contact[];
    date: string;
    /** Plain text body (React escapes it). */
    body: string;
    /** HTML body, sanitized on the server; rendered only inside a sandboxed frame (EMAIL_RENDERING.md). */
    html?: string | null;
    /** Remote images the server removed because they were not requested. */
    remoteImages?: number;
    attachments: Attachment[];
}

export interface MailThread {
    id: string;
    accountId: string;
    subject: string;
    snippet: string;
    participants: string;
    lastMessageAt: string;
    unread: boolean;
    starred: boolean;
    /** Gmail system labels this thread carries (inbox, sent, drafts, spam, trash). "all" and "starred" are derived. */
    folders: Exclude<SystemFolder, 'all' | 'starred'>[];
    category: MailCategory | null;
    labelIds: string[];
    hasAttachments: boolean;
    messages: MailMessage[];
    /** Present on draft threads. */
    draft?: ComposeDraft;
}

/** Which slice of mail is on screen. accountId null = unified "All accounts" view. */
export interface MailView {
    accountId: string | null;
    /** Unified scope: absent means all accounts; [] deliberately selects none. */
    accountIds?: string[];
    folder: SystemFolder;
    category: MailCategory;
    labelId: string | null;
    query: string;
}

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward';

export interface ComposeDraft {
    id: string;
    mode: ComposeMode;
    fromAccountId: string;
    to: Contact[];
    cc: Contact[];
    bcc: Contact[];
    subject: string;
    bodyHtml: string;
    plainText: boolean;
    attachments: Attachment[];
    threadId: string | null;
    /** The message being answered or forwarded ("account:message"): the server derives threading headers from it. */
    source?: string | null;
    /** Real mode: the last revision Gmail has for this draft (autosaves only move forward). */
    revision?: number;
}

/** Composer save state shown next to the Send button. */
export type DraftStatus = 'idle' | 'unsaved' | 'saving' | 'saved' | 'failed';

/** Result of a send: Gmail accepted it, or the answer was lost and Sent must be checked before sending again. */
export type SendResult = 'sent' | 'uncertain';

/** Gmail's own counters for one account (labels.get), not counts of loaded rows. */
export interface MailCounts {
    complete?: boolean;
    inbox: number;
    drafts: number;
    spam: number;
    categories: Record<MailCategory, number>;
    categoriesEnabled: boolean;
}

/** Live Gmail state (real mode only). The list in `threads` is already filtered by Gmail for the current view. */
export interface RemoteMailState {
    syncing?: boolean;
    lastSyncedAt?: string | null;
    status: 'idle' | 'loading' | 'ready' | 'error';
    error: { message: string; reason?: string } | null;
    nextPageToken: string | null;
    loadingMore: boolean;
    /** Some rows could not be fetched; a refresh may bring them back. */
    partial: boolean;
    estimate: number;
    counts: Record<string, MailCounts>;
    accountHealth?: { id: string; status: 'pending' | 'ready' | 'failed'; error?: string; reason?: string; syncing?: boolean; stale?: boolean }[];
    /** The open conversation: the list row at once, then the full messages. */
    reader: { status: 'idle' | 'loading' | 'ready' | 'error'; error: string | null; images: boolean; thread: MailThread | null };
    /** Conversations with a change on its way to Gmail. */
    pending: string[];
    /** Outcome of the last mailbox action, shown briefly. */
    notice: { kind: 'success' | 'error'; text: string } | null;
    /** Background sync status from the local poll (Phase 08); absent in the demo. */
    background?: BackgroundStatus;
}

export type SyncHealth = 'connected' | 'up_to_date' | 'syncing' | 'rate_limited' | 'temporary_error' | 'reconnect_required' | 'disconnected';

export interface MailNotification {
    id: number;
    accountId: string;
    threadId: string | null;
    /** Null when hidden by the privacy setting. */
    sender: string | null;
    subject: string | null;
    silent: boolean;
    read: boolean;
    at: string;
}

export interface BackgroundStatus {
    accounts: {
        id: string;
        health: SyncHealth;
        lastSyncedAt: string | null;
        error: string | null;
        unread: number;
        muted: boolean;
        version: string;
    }[];
    unseen: number;
    latestId: number;
    quiet: boolean;
    /** Server-level switch (EMAIL_BACKGROUND_SYNC_ENABLED). */
    available: boolean;
}

export interface MailboxState {
    accounts: MailAccount[];
    labels: MailLabel[];
    threads: MailThread[];
    view: MailView;
    openThreadId: string | null;
    loading: boolean;
    remote?: RemoteMailState;
}

export type BulkAction = 'archive' | 'unarchive' | 'trash' | 'restore' | 'spam' | 'notSpam' | 'read' | 'unread' | 'star' | 'unstar';

export type BulkActionWithLabel = BulkAction | 'label' | 'unlabel';

export type AccountPatch = Partial<Pick<MailAccount, 'nickname' | 'color' | 'icon' | 'signature' | 'notificationsMuted'>>;

/**
 * Everything the dashboard can ask the mailbox to do.
 * Every thread action is applied through the thread's own accountId, never the currently selected account.
 */
export interface MailboxController {
    state: MailboxState;
    /** True while the data comes from local fixtures; the UI then shows demo notices. */
    isDemo: boolean;
    setView(patch: Partial<MailView>): void;
    openThread(threadId: string | null): void;
    refresh(): void;
    applyToThreads(threadIds: string[], action: BulkAction): void;
    toggleLabel(threadIds: string[], labelId: string): void;
    createLabel(accountId: string, name: string): void;
    /** Demo only: adds a simulated account. Real accounts come only from Google's OAuth callback. */
    addAccount(input: { email: string; nickname: string }): MailAccount;
    /** Real mode: leaves for Google's consent page (absent in the demo). */
    connectGoogle?(options?: { onFinish?: () => void }): void;
    updateAccount(accountId: string, patch: AccountPatch): void;
    moveAccount(accountId: string, direction: -1 | 1): void;
    setDefaultAccount(accountId: string): void;
    disconnectAccount(accountId: string): void;
    reconnectAccount(accountId: string): void;
    removeAccount(accountId: string): void;
    /** Demo: stores locally. Real: saves to Gmail Drafts and resolves with the revision Gmail holds. */
    saveDraft(draft: ComposeDraft): void | Promise<number>;
    /** Removes the draft (from Gmail Drafts in real mode). `accountId` is the account that holds it. */
    discardDraft(draftId: string, accountId?: string): void | Promise<void>;
    /**
     * Resolves 'sent' only after the provider confirmed acceptance, or 'uncertain' when the answer was lost.
     * `submissionId` stays the same for retries of one message, so it can never be sent twice.
     */
    send(draft: ComposeDraft, submissionId?: string): Promise<SendResult | void>;
    /** Real mode: asks Google for gmail.modify on an existing account (leaves for Google's consent page). */
    upgradeAccount?(accountId: string): void;
    /** Real mode: uploads a file for the composer (private, temporary). */
    uploadAttachment?(file: File): Promise<Attachment>;
    /** Real mode: removes a file uploaded for the composer. */
    removeUpload?(attachmentId: string): void;
    /** Real mode: the Gmail draft in a conversation from the Drafts folder, ready for the composer. */
    openDraft?(threadId: string): Promise<ComposeDraft>;
    /** Real mode: clears the last action notice. */
    dismissNotice?(): void;
    /** Set when mailbox changes are unavailable (read-only Gmail access); the UI disables those controls with this reason. */
    readOnly?: string;
    /** Real mode: fetches the next page of the current view. */
    loadMore?(): void;
    retryAccount?(accountId: string): void;
    /** Real mode: reloads the open conversation with remote images allowed. */
    loadImages?(): void;
    /** Real mode: retries the open conversation after an error. */
    retryThread?(): void;
    /** Real mode: URL of an attachment (authenticated download; inline only for safe image types). */
    attachmentUrl?(accountId: string, attachmentId: string, inline?: boolean): string;
}
