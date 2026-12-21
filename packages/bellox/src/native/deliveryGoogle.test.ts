import { describe, expect, it } from 'vitest';
import { agentPost, allowedPost, authorBinding, publicText } from './deliveryGoogle.js';

describe('native Docs author and output boundaries', () => {
  it('keeps exact-case display-name access for both API author shapes', () => {
    expect(allowedPost({ postId: 'a', authorName: 'Allowed' }, ['Allowed'])).toBe(true);
    expect(allowedPost({ postId: 'b', author: { displayName: 'Allowed', me: false } }, ['Allowed'])).toBe(true);
    expect(allowedPost({ postId: 'c', author: { displayName: 'Allowed', anonymous: true } }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'd', authorName: 'Stranger' }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'e', authorName: 'allowed' }, ['Allowed'])).toBe(false);
    expect(allowedPost({ postId: 'f', authorName: 'Allowed' }, [])).toBe(false);
  });
  it('retains identity in source bindings and rejects every leading agent role marker', () => {
    expect(authorBinding({ authorName: 'A', identity: { id: 'one' } })).not.toBe(authorBinding({ authorName: 'A', identity: { id: 'two' } }));
    for (const content of ['OldBlue-agent: Answer', 'Project-PM-agent: Answer', 'Worker-agent: Answer']) expect(agentPost({ content })).toBe(true);
    for (const content of ['OldBlue: What is next?', 'X PM: Can you explain?', 'Explain the label Worker-agent: to me']) {
      expect(agentPost({ content })).toBe(false);
    }
    expect(agentPost({ content: 'Normalized answer\n\n[bellox-native:12345678-abcd-1234-abcd-123456789abc]  ' })).toBe(true);
  });
  it('prevents recognizable credentials and local paths from reaching a reply', () => {
    for (const text of ['See /home/example/private', 'See /Users/example/file', 'Open file:///private/result', 'secret=example-value', 'Bearer abcdefghijklmnopqrstuvwxyz']) expect(publicText(text)).toBe(false);
    expect(publicText('Result: https://docs.google.com/document/d/example/edit?tab=project')).toBe(true);
  });
});
