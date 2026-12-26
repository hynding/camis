/** DEPLOY.md's section on API tokens: their encryption key, and what a custom one is refused. */
export const API_TOKENS_DEPLOY = `## API tokens

\`config/admin.ts\` reads \`ENCRYPTION_KEY\`, any secret string, with which Strapi encrypts an API token
so the admin panel can show it again. Set one of your own in production, and keep it: under another,
the tokens made before still work and are no longer shown. Without one Strapi warns, and shows a
token only once, when it is made.

A custom API token is held to its own scopes, and stands for no role or user. Where the project's
roles restrict anyone, the generated controllers answer it 403 on an action some role holds under a
condition and on a type from which a file or a polymorphic relation is reached, and leave out of
what it populates or filters the entries a role reads under a condition; the upload API answers it
403. Everywhere else it reads and writes as far as its scopes go. The gap report lists each, as
\`apiCustomToken\`. As Strapi has it, an update of one type can move entries of another through a
relation that shows on both, for a token that holds the update of the type written and the \`find\` of
the other: give a token both only where it may move those too. A full-access or read-only token is
held to no condition at all: give one only to a client that may read every entry.
`;
