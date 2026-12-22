/**
 * The Google operations OxBell uses, each one gwscli command, with its output
 * checked and narrowed to what OxBell reads. Shapes follow `gwscli <service>
 * <tool> --schema` for the version in BUILT_AGAINST.
 */
import { resolve } from 'node:path';
import { fail, type GoogleResult, type Gwscli } from './gwscli.js';

export const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

export interface DriveFile {
  id: string;
  title: string;
  mimeType: string;
  parentId?: string;
  /** Email address of the owner, when Drive reports one. */
  owner?: string;
  trashed: boolean;
  viewUrl?: string;
}

/**
 * One post in a comment thread. gwscli reports the author only as
 * `authorName`, a display name: it is not an identity, and anyone can choose
 * the same name. The Hub watcher uses a display-name allow-list; document
 * sharing controls who can comment at all.
 */
export interface CommentPost {
  postId: string;
  authorName: string;
  content: string;
  modifiedTime?: string;
}

export interface CommentThread {
  commentId: string;
  status: string;
  headPost: CommentPost;
  replies: CommentPost[];
}

export type CellValue = string | number | boolean;

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** Quotes a value for a Drive search query. */
export function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function toFile(raw: unknown): DriveFile | undefined {
  if (!isRecord(raw) || !text(raw.id)) return undefined;
  return {
    id: raw.id as string,
    title: text(raw.title) ?? '',
    mimeType: text(raw.mimeType) ?? '',
    parentId: text(raw.parentId),
    owner: text(raw.owner),
    trashed: raw.trashed === true,
    viewUrl: text(raw.viewUrl),
  };
}

function toPost(raw: unknown): CommentPost | undefined {
  if (!isRecord(raw) || !text(raw.postId)) return undefined;
  return {
    postId: raw.postId as string,
    authorName: text(raw.authorName) ?? '',
    content: text(raw.content) ?? '',
    modifiedTime: text(raw.modifiedTime),
  };
}

function toThread(raw: unknown): CommentThread | undefined {
  if (!isRecord(raw) || !text(raw.commentId)) return undefined;
  const headPost = toPost(raw.headPost);
  const replies = Array.isArray(raw.replies) ? raw.replies.map(toPost) : [];
  if (!headPost || replies.some((reply) => !reply)) return undefined;
  return { commentId: raw.commentId as string, status: text(raw.status) ?? 'STATUS_UNSPECIFIED', headPost, replies: replies as CommentPost[] };
}

const unexpected = (command: string) => fail('failed', `gwscli ${command} returned output OxBell does not recognize.`);

/** Maps a successful result through `read`; output that `read` rejects is a failure. */
function shape<T>(result: GoogleResult<unknown>, command: string, read: (value: unknown) => T | undefined): GoogleResult<T> {
  if (!result.ok) return result;
  const value = read(result.value);
  return value === undefined ? unexpected(command) : { ok: true, value };
}

const MAX_PAGES = 100;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;

export function createWorkspace(gwscli: Gwscli) {
  const fileResult = (result: GoogleResult<unknown>, command: string) => shape(result, command, toFile);

  async function find(query: string): Promise<GoogleResult<DriveFile[]>> {
    const files = new Map<string, DriveFile>(); // pages can repeat a file
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const result = await gwscli.call('drive', 'search_files', { query, excludeContentSnippets: true, pageToken });
      if (!result.ok) return result;
      if (!isRecord(result.value) && result.value !== null) return unexpected('drive search_files');
      const raw = isRecord(result.value) ? result.value : {};
      const list = Array.isArray(raw.files) ? raw.files.map(toFile) : [];
      if (list.some((file) => !file)) return unexpected('drive search_files');
      for (const file of list as DriveFile[]) files.set(file.id, file);
      pageToken = text(raw.nextPageToken);
      if (!pageToken || list.length === 0) return { ok: true, value: [...files.values()] };
    }
    return fail('failed', `drive search_files returned more than ${MAX_PAGES} pages for one query.`);
  }

  return {
    drive: {
      /** Files matching a Drive search query, across all pages. Trashed files are left out unless the query asks. */
      find,
      /** The files directly inside a folder. */
      list: (folderId: string) => find(`parentId = ${quote(folderId)}`),
      get: async (fileId: string) => fileResult(
        await gwscli.call('drive', 'get_file_metadata', { fileId, excludeContentSnippets: true }), 'drive get_file_metadata'),
      createFolder: async (title: string, parentId = 'root') => fileResult(
        await gwscli.call('drive', 'create_file', { title, parentId, contentMimeType: FOLDER_MIME_TYPE }), 'drive create_file'),
      /** Uploads a local file unchanged; Drive does not convert it to a Google type. Paths are made absolute for gwscli. */
      upload: async (localPath: string, to: { title: string; parentId: string; contentMimeType?: string }) => fileResult(
        await gwscli.call('drive', 'create_file', {
          title: to.title,
          parentId: to.parentId,
          filePath: resolve(localPath),
          contentMimeType: to.contentMimeType ?? 'application/octet-stream',
          disableConversionToGoogleType: true,
        }, UPLOAD_TIMEOUT_MS), 'drive create_file'),
      /** Saves a file's content to a local path. Google files are exported, as plain text unless exportMimeType says otherwise. */
      download: async (fileId: string, destinationPath: string, exportMimeType?: string): Promise<GoogleResult<{ path: string }>> => {
        const path = resolve(destinationPath);
        const result = await gwscli.call('drive', 'download_file_content', { fileId, destinationPath: path, exportMimeType }, UPLOAD_TIMEOUT_MS);
        return result.ok ? { ok: true, value: { path } } : result;
      },
      copy: async (fileId: string, to: { title?: string; parentId?: string } = {}) => fileResult(
        await gwscli.call('drive', 'copy_file', { fileId, title: to.title, parentId: to.parentId }), 'drive copy_file'),
      /** Creates a Google Doc from Markdown text: Drive converts it, as when a user opens a .md file in Docs. */
      createDocument: async (title: string, parentId: string, markdown: string) => fileResult(
        await gwscli.call('drive', 'create_file', { title, parentId, textContent: markdown, contentMimeType: 'text/markdown' }), 'drive create_file'),
      /** Creates an empty native Doc; the shared Hub renderer owns its content. */
      createEmptyDocument: async (title: string, parentId: string) => fileResult(
        await gwscli.call('drive', 'create_file', { title, parentId, contentMimeType: 'application/vnd.google-apps.document' }), 'drive create_file'),
      /** Moves a file to Drive's trash. Google returns an empty response on success. */
      trash: async (fileId: string): Promise<GoogleResult<{ id: string }>> => {
        const result = await gwscli.call('drive', 'trash_file', { fileId });
        return result.ok ? { ok: true, value: { id: fileId } } : result;
      },
    },
    docs: {
      /** The document as JSON, with its text and structure. */
      read: async (documentId: string) => shape(
        await gwscli.call('docs', 'read_doc', { documentId }), 'docs read_doc', (value) => (isRecord(value) && isRecord(value.content) ? value.content : undefined)),
      /** Comment threads, open and resolved. Each post names its author only by display name. */
      listComments: async (documentId: string): Promise<GoogleResult<CommentThread[]>> => {
        const result = await gwscli.call('drive', 'read_file_content', { fileId: documentId, includeComments: true });
        if (result.ok && isRecord(result.value) && result.value.commentsNotSupported === true) {
          return fail('failed', 'Google does not support comments on this file type.');
        }
        return shape(result, 'drive read_file_content', (value) => {
          if (!isRecord(value)) return undefined;
          const threads = Array.isArray(value.commentThreads) ? value.commentThreads.map(toThread) : value.commentThreads === undefined ? [] : [undefined];
          return threads.every(Boolean) ? (threads as CommentThread[]) : undefined;
        });
      },
      reply: async (documentId: string, commentId: string, content: string) => shape(
        await gwscli.call('drive', 'add_comment_reply', { fileId: documentId, commentId, replyContent: content }), 'drive add_comment_reply', toPost),
      /** Applies documents.batchUpdate requests in order, one --requests flag each; when one is invalid, none applies. */
      update: async (documentId: string, requests: readonly object[], requiredRevisionId?: string) => shape(
        await gwscli.call('docs', 'update_doc', { documentId, requests: requests.map((request) => JSON.stringify(request)),
          ...(requiredRevisionId ? { writeControl: JSON.stringify({ requiredRevisionId }) } : {}) }), 'docs update_doc',
        (value) => (isRecord(value) ? value : undefined)),
    },
    sheets: {
      read: async (spreadsheetId: string, range: string) => shape(
        await gwscli.call('sheets', 'get_values', { spreadsheetId, range }), 'sheets get_values',
        (value) => (isRecord(value) ? { range: text(value.range) ?? range, values: Array.isArray(value.values) ? (value.values as unknown[][]) : [] } : undefined)),
      /** Writes rows into a range; one --values flag per row, as a JSON array. */
      write: async (spreadsheetId: string, range: string, rows: CellValue[][]) => shape(
        await gwscli.call('sheets', 'update_values', { spreadsheetId, range, values: rows.map((row) => JSON.stringify(row)) }), 'sheets update_values',
        (value) => (isRecord(value) ? value : undefined)),
    },
  };
}

export type Workspace = ReturnType<typeof createWorkspace>;
