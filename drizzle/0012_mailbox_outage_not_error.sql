-- Until this release an IMAP server that could not be reached (down,
-- refusing connections, timing out) set the mailbox to `error` as if it had
-- refused the login, and polling stopped for good. Now only a refused login
-- does. Mailboxes stopped by a network failure go back to `connected`, and
-- the next poll reads from the stored position, so no mail is lost.
UPDATE "mailboxes"
SET "status" = 'connected', "status_detail" = NULL
WHERE "kind" = 'imap'
  AND "status" = 'error'
  AND "status_detail" ~ '^(connect )?(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN)\M';
