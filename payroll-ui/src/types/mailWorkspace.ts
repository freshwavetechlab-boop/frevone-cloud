export type MailFolder = 'Inbox' | 'Sent' | 'Outbox' | 'Drafts' | 'Archived'
export type MailSource = 'Incoming' | 'Outgoing' | 'Draft'
export type MailComposeMode = 'New' | 'Reply' | 'ReplyAll' | 'Forward'
export type MailResult<T> = { ok: boolean; data: T; error?: string; status?: number }
export type MailRecipientSuggestion = { email: string; displayName?: string; source?: string }
export type MailRecipientLookup = (search: string, limit?: number) => Promise<MailResult<{ items: MailRecipientSuggestion[] }>>
export type MailReference = { kind: 'Incoming' | 'Outgoing'; id: number }
export type MailAttachment = { id: number; publicId: string; fileName: string; fileSizeBytes: number; contentType?: string; entityAttachmentId?: number; messageId?: number; contentKey?: string; messageSource?: 'Incoming' | 'Outgoing'; isOriginal?: boolean; status?: string; error?: string }
export type MailSetup = {
  fromAddress: string; fromName: string; deliveryEnabled: boolean; deliveryPaused: boolean; imapEnabled: boolean; settingsConfigured: boolean
  lastSyncAtUtc?: string | null; syncError?: string | null; attachmentFieldConfigurationId?: number | null
  canCompose?: boolean; canSync?: boolean
  folders: { name: MailFolder; total: number; unread: number }[]
}
export type MailMessage = {
  id: number; source: MailSource; threadKey: string; messageId: string; subject: string; preview: string
  fromAddress: string; fromName: string; toAddresses: string[]; ccAddresses: string[]; bccAddresses: string[]
  status: string; dateUtc: string; isRead: boolean; isStarred: boolean; isArchived: boolean; hasAttachments: boolean; attachmentCount: number
  direction?: 'Inbound' | 'Outbound'
  bodyStatus?: string; attachmentStatus?: string; attachmentError?: string; expectedAttachmentCount?: number
}
export type MailMessageDetail = MailMessage & { body: string; bodyText: string; headers: Record<string, string>; inReplyTo?: string | null; references: string[]; attachments: MailAttachment[] }
export type MailListQuery = { folder: MailFolder; page: number; pageSize: number; search: string; unreadOnly?: boolean; starredOnly?: boolean; fromDate?: string; toDate?: string; status?: string }
export type MailList = { items: MailMessage[]; total: number; page: number; pageSize: number }
export type MailDraftFields = { to: string[]; cc: string[]; bcc: string[]; subject: string; body: string }
export type MailDraftInput = Partial<MailDraftFields> & { mode: MailComposeMode; source?: MailReference }
export type MailDraft = MailDraftFields & {
  id: number; mode: MailComposeMode; source?: MailReference; revision: number; status: 'Draft' | 'Queued'; updatedAtUtc: string
  attachmentFieldConfigurationId?: number | null; attachments: MailAttachment[]
}
export type MailSendResult = { queueId: number; conversationId?: number | null; draftId: number; status: 'Queued' | 'Sent' }
export type MailComposeSession = { mode: MailComposeMode; source?: MailReference; draftId?: number; defaultTo?: string[] }

// Each embedding supplies its own authorized adapter. The workspace never falls
// back from a candidate/client adapter to a global mailbox API.
export type MailWorkspaceAdapter = {
  setup: () => Promise<MailResult<MailSetup>>
  recipients?: MailRecipientLookup
  sync?: () => Promise<MailResult<unknown>>
  retryFiles?: (incomingId: number) => Promise<MailResult<unknown>>
  list: (query: MailListQuery) => Promise<MailResult<MailList>>
  detail: (source: MailSource, id: number) => Promise<MailResult<MailMessageDetail | null>>
  thread?: (threadKey: string) => Promise<MailResult<{ threadKey: string; messages: MailMessageDetail[] }>>
  state?: (source: MailSource, id: number, state: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean }) => Promise<MailResult<unknown>>
  createDraft: (input: MailDraftInput) => Promise<MailResult<MailDraft | null>>
  loadDraft: (id: number) => Promise<MailResult<MailDraft | null>>
  saveDraft: (id: number, input: MailDraftFields & { revision: number }) => Promise<MailResult<MailDraft | null>>
  deleteDraft?: (id: number) => Promise<MailResult<unknown>>
  sendDraft: (id: number, input: { requestId: string; revision: number }) => Promise<MailResult<MailSendResult | null>>
  uploadAttachment?: (draft: MailDraft, file: File) => Promise<MailResult<MailAttachment | null>>
  removeAttachment?: (draft: MailDraft, file: MailAttachment) => Promise<MailResult<unknown>>
  previewAttachment?: (file: MailAttachment) => void | Promise<void>
}
