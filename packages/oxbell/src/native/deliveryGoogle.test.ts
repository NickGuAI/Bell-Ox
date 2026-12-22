import { describe, expect, it } from 'vitest';
import { agentPost, allowedPost, author, authorBinding, publicText } from './deliveryGoogle.js';

describe('native Docs author and output boundaries', () => {
  it('rejects display-name-only access for both API author shapes', () => {
    expect(allowedPost({ postId: 'a', authorName: 'Allowed' }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'b', author: { displayName: 'Allowed', me: false } }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'c', author: { displayName: 'Allowed', anonymous: true } }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'd', authorName: 'Stranger' }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'e', authorName: 'allowed' }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'f', authorName: 'Allowed' }, [])).toBe(false);
  });
  it.each(['Own', 'Owner Extra', 'owner'])('does not authorize a name variant: %s', displayName => {
    expect(allowedPost({ postId: 'variant', author: { displayName } }, ['Owner'])).toBe(false);
    expect(allowedPost({ postId: 'variant', authorName: displayName }, ['Owner'])).toBe(false);
  });
  it('keeps the Docs user resource in a source binding even when display names match', () => {
    const original = { author: { displayName: 'Owner', user: 'users/100000000000000000001' } };
    const replacement = { author: { displayName: 'Owner', user: 'users/100000000000000000002' } };
    expect(authorBinding(original)).not.toBe(authorBinding(replacement));
    expect(authorBinding(original)).not.toBe(authorBinding({ author: { displayName: 'Owner' } }));
  });
  describe('verified owner resource with a different Docs display name', () => {
    const identity = { account: 'owner@example.test', user: 'users/100000000000000000001' };
    const docsAuthor = { displayName: 'Owner | Example Company', user: identity.user };

    it('authorizes the exact bound user, never a display name without account evidence', () => {
      expect(allowedPost({ postId: 'owner-post', author: docsAuthor }, ['Owner'], identity, 'Owner')).toBe(true);
      expect(allowedPost({ postId: 'owner-post', author: docsAuthor }, ['Owner'])).toBe(false);
    });

    it.each([
      { displayName: 'Owner', user: identity.user },
      { displayName: 'Owner', me: true },
      { displayName: 'Owner', emailAddress: identity.account },
    ])('requires verified account evidence for an exact owner name: %j', candidate => {
      expect(allowedPost({ postId: 'owner-post', author: candidate }, ['Owner'], identity, 'Owner')).toBe(true);
    });

    it.each([
      { displayName: 'Owner' },
      { displayName: 'Owner | Example Company' },
      { ...docsAuthor, user: 'users/100000000000000000002' },
      { displayName: 'Owner', user: 'users/100000000000000000002' },
      { ...docsAuthor, user: 'people/100000000000000000001' },
      { ...docsAuthor, user: [identity.user, 'users/100000000000000000002'] },
      { ...docsAuthor, anonymous: true },
      { ...docsAuthor, me: false },
      { ...docsAuthor, emailAddress: 'different@example.test' },
    ])('rejects missing, mismatched, ambiguous or contradictory identity: %j', candidate => {
      expect(allowedPost({ postId: 'owner-post', author: candidate }, ['Owner'], identity, 'Owner')).toBe(false);
    });

    it.each([{ names: [] }, { names: ['Collaborator'] }])('keeps the authenticated owner enabled whatever the README names: %j', ({ names }) => {
      expect(allowedPost({ postId: 'owner-post', author: docsAuthor }, names, identity, 'Owner')).toBe(true);
    });

    it('requires a chip grant and verified profile proof for a collaborator with an owner binding present', () => {
      const collaborator = { displayName: 'Collaborator', emailAddress: 'collaborator@example.test', me: false, user: 'users/200000000000000000001' };
      const granted = { authors: ['Owner', 'Collaborator'], owner: 'Owner', source: 'readme' as const, ownerIdentity: identity, account: identity.account,
        grants: [{ email: 'collaborator@example.test' }] };
      expect(allowedPost({ postId: 'collaborator-post', authorName: 'Collaborator' }, ['Owner', 'Collaborator'], identity, 'Owner')).toBe(false);
      expect(allowedPost({ postId: 'collaborator-post', author: collaborator }, granted)).toBe(false);
      expect(allowedPost({ postId: 'collaborator-post', author: collaborator },
        { ...granted, verifiedGuests: [{ user: collaborator.user, email: 'collaborator@example.test' }] })).toBe(true);
      expect(allowedPost({ postId: 'collaborator-post', authorName: 'Collaborator Extra' }, ['Owner', 'Collaborator'], identity, 'Owner')).toBe(false);
    });
  });
  it('retains identity in source bindings and rejects every leading agent role marker', () => {
    expect(authorBinding({ authorName: 'A', identity: { id: 'one' } })).not.toBe(authorBinding({ authorName: 'A', identity: { id: 'two' } }));
    for (const content of ['OldBlue-agent: Answer', 'Project-PM-agent: Answer', 'Worker-agent: Answer', '  sample.v2_PM-agent\t: Answer']) expect(agentPost({ content })).toBe(true);
    for (const content of ['OldBlue: What is next?', 'X PM: Can you explain?', 'Explain the label Worker-agent: to me',
      'Please ask Worker-agent: for help', 'What does OldBlue-agent: mean?', 'Worker-agent\n: ordinary text']) {
      expect(agentPost({ content })).toBe(false);
    }
    expect(agentPost({ content: 'Normalized answer\n\n[oxbell-native:12345678-abcd-1234-abcd-123456789abc]  ' })).toBe(true);
  });
  it('recognizes only a complete terminal native receipt marker', () => {
    const marker = '[oxbell-native:12345678-abcd-1234-abcd-123456789abc]';
    expect(agentPost({ content: `Normalized answer\r\n${marker.toUpperCase()}\r\n` })).toBe(true);
    for (const content of ['[oxbell-native:a-b]', '[oxbell-native:12345678-abcd-1234-abcd-123456789ab]',
      `${marker} Can you explain this?`, `Example ${marker.slice(0, -1)}`]) {
      expect(agentPost({ content })).toBe(false);
    }
  });
  it('does not turn a display name into trusted reply identity', () => {
    expect(author({ postId: 'reply', authorName: 'Owner' })).toEqual({ name: 'Owner', email: '', id: '', me: undefined, anonymous: false });
    expect(author({ author: { displayName: 'Owner', me: false }, authorIsMe: true }).me).toBe(false);
    expect(author({ authorName: 'Owner', identity: { emailAddress: ' OWNER@EXAMPLE.TEST ', id: 'account-id', me: true } }))
      .toEqual({ name: 'Owner', email: 'owner@example.test', id: 'account-id', me: true, anonymous: false });
    // Contradictory author evidence must survive normalization for the caller
    // to reject it, including when a returned post ID is available.
    expect(author({ author: { displayName: 'Owner', me: true, identity: { emailAddress: 'other@example.test' } } }))
      .toMatchObject({ me: true, email: 'other@example.test' });
    expect(author({ authorName: 'Owner', identity: { anonymous: true, me: true } }).anonymous).toBe(true);
  });
  it('prevents recognizable credentials and local paths from reaching a reply', () => {
    for (const text of ['See /home/example/private', 'See /Users/example/file', 'Open file:///private/result', 'secret=example-value', 'Bearer abcdefghijklmnopqrstuvwxyz']) expect(publicText(text)).toBe(false);
    expect(publicText('Result: https://docs.google.com/document/d/example/edit?tab=project')).toBe(true);
  });
});
