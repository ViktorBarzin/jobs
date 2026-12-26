# Anonymised Comp Points outlive their User

The Market screen pools Comp Points from every User's recruiter mail. When a User deletes their account, Job Hunter deletes their Recruiter Threads, Drafts, Connected Mailboxes, LLM Key and Profile, and keeps the Comp Points they added. A pooled Comp Point holds company, level, location, pay and date. It holds no link to a thread, a recruiter or a User, so after deletion nothing ties it back to the person. Without this rule the pool would shrink each time someone leaves, and a Market Bucket could drop below its threshold of 3 Comp Points from 2 Users.

## Considered options

- **Delete every Comp Point a User added.** Rejected: the pool is the product's shared value, and the kept rows are not personal data once unlinked.

## Consequences

- The link from a Comp Point to the Users who saw it lives in a separate table, and the Comp Point also stores how many distinct Users have seen it. Deleting a User deletes their link rows and leaves the count alone. The 2-User rule reads the count.
- The privacy page has to say this before sign-up.
