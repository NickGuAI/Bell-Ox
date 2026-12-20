import { describe, expect, it } from 'vitest';
import { attachmentDestination } from './attachmentDestination';

describe('attachment destinations', () => {
  const server = 'http://127.0.0.1:3005';
  it('allows the selected server without an external-storage choice', () => {
    expect(attachmentDestination(`${server}/blob`, server, '')).toEqual({ url: `${server}/blob`, isServer: true });
  });
  it('requires an exact selected origin, including scheme and port', () => {
    for (const url of ['https://storage.example/blob', 'http://127.0.0.1:3006/blob', 'https://127.0.0.1:3005/blob']) {
      expect(() => attachmentDestination(url, server, '')).toThrow('External attachment storage is disabled');
    }
    expect(attachmentDestination('https://storage.example/blob?signature=fixture', server, 'https://storage.example').isServer).toBe(false);
    expect(() => attachmentDestination('https://storage.example.other/blob', server, 'https://storage.example')).toThrow();
  });
  it('rejects origin-prefix lookalikes and URL user information', () => {
    expect(() => attachmentDestination('https://server.example.other/blob', 'https://server.example', '')).toThrow();
    expect(() => attachmentDestination('https://server.example@other.example/blob', 'https://server.example', '')).toThrow();
  });
  it('validates the explicit list and keeps signed URLs out of errors', () => {
    expect(() => attachmentDestination('file:///blob', server, '')).toThrow();
    expect(() => attachmentDestination(`${server}/blob`, server, 'https://storage.example/path')).toThrow();
    expect(() => attachmentDestination('https://storage.example/blob?signature=private-value', server, '')).toThrow(/^External attachment storage is disabled\./);
  });
});
