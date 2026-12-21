// Synthetic identity and the direct gwscli docs update_doc insertComment receipt.
// Google resolves this display name differently from the People profile name.
export const OWNER_USER = 'users/123456789012345678901';
export const OWNER_AUTHOR = { user: OWNER_USER, displayName: 'Owner | Example' };

export function ownerCommentReceipt(content, revision = 'fixture-revision-2') {
  return {
    replies: [{ errors: [], warnings: [], api_replies: [{ insertComment: { commentThread: {
      commentId: 'fixture-owner-binding', anchorId: 'fixture-owner-anchor',
      headPost: { postId: 'fixture-owner-post', author: { ...OWNER_AUTHOR }, content },
      status: 'OPEN', plainTextQuote: 'W',
    } } }] }],
    writeControl: { requiredRevisionId: revision },
  };
}
