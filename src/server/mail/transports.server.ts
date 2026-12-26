/**
 * The real mail clients `externals()` hands out outside fake mode: imapflow
 * for IMAP and nodemailer for SMTP (research R2), and the Gmail REST API
 * with Google OAuth over fetch (research R1). One attempt per call.
 *
 * `readerFor` and `senderFor` (clients.server.ts) build a Connected
 * Mailbox's reader and sender from its row, behind the host guard.
 */
export { createGoogleApi } from "./google-api.server";
export { createImapReader } from "./imap.server";
export { createSmtpSender } from "./smtp.server";
